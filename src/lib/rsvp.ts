import { closeEvent } from "./close";
import { formatDate, formatInstant } from "./dates";
import { sql } from "./db";
import { recordEntry, type EntrySource, type EntryStatus } from "./entries";
import { eventMatchColumns, eventMatchJoins, type EventMatch } from "./matches";
import { findPlayerByLineUser } from "./players";

export type EventSummary = EventMatch & {
  id: string;
  team_id: string;
  race_id: string | null;
  race_name: string;
  note: string;
  event_date: string;
  start_time: string;
  deadline_at: Date;
  closed_at: Date | null;
  roster_token: string;
};

export type Counts = { yes: number; no: number; pending: number };

export type RsvpResult =
  | { kind: "ok"; event: EventSummary; status: EntryStatus; counts: Counts }
  | { kind: "expired"; event: EventSummary; status: EntryStatus }
  | { kind: "locked"; event: EventSummary }
  | { kind: "not_member"; event: EventSummary }
  | { kind: "not_registered" }
  | { kind: "not_found" };

export async function getEventSummary(eventId: string): Promise<EventSummary | null> {
  if (!/^\d+$/.test(eventId)) return null;
  const [event] = await sql<EventSummary[]>`
    SELECT e.id, e.team_id, e.race_id, COALESCE(r.name, e.roster->>'race_name', '') AS race_name,
           COALESCE(r.note, e.roster->>'note', '') AS note,
           e.event_date::text AS event_date, e.start_time, e.deadline_at, e.closed_at, e.roster_token,
           ${eventMatchColumns()}
    FROM race_events e LEFT JOIN races r ON r.id = e.race_id ${eventMatchJoins()}
    WHERE e.id = ${eventId}`;
  return event ?? null;
}

export async function countEntries(eventId: string, raceId: string | null): Promise<Counts> {
  const [row] = await sql<Counts[]>`
    SELECT count(*) FILTER (WHERE en.status = 'yes')::int AS yes,
           count(*) FILTER (WHERE en.status = 'no')::int AS no,
           count(*) FILTER (WHERE en.status IS NULL)::int AS pending
    FROM race_players rp
    LEFT JOIN entries en ON en.event_id = ${eventId} AND en.player_id = rp.player_id
    WHERE rp.race_id = ${raceId}`;
  return row;
}

export function isExpired(event: Pick<EventSummary, "closed_at" | "deadline_at">, now: Date = new Date()): boolean {
  return Boolean(event.closed_at) || event.deadline_at <= now;
}

/** 過期時給使用者看的說明（LINE 與 API 共用同一段文字）。 */
export function expiredText(event: EventSummary, status: EntryStatus): string {
  const what = status === "yes" ? "當天賽事加入失敗" : "本次回覆未登記";
  return `${event.race_name} ${formatDate(event.event_date)} ${event.start_time} 的登記已於 ${formatInstant(event.deadline_at)} 截止，${what}。`;
}

/**
 * 成員回覆是否參加。LINE 按鈕與 API 都走這裡，截止判斷一致：
 * 截止後一律回傳 expired，不會寫入。
 */
export async function respondToEvent(
  lineUserId: string,
  eventId: string,
  status: EntryStatus,
  source: EntrySource,
  opts: { teamId?: string; now?: Date } = {},
): Promise<RsvpResult> {
  const now = opts.now ?? new Date();
  const event = await getEventSummary(eventId);
  // 從 LINE 按鈕進來時，場次必須屬於這個 Bot 的隊伍。
  if (!event || (opts.teamId && event.team_id !== opts.teamId)) return { kind: "not_found" };
  const player = await findPlayerByLineUser(event.team_id, lineUserId);
  if (!player) return { kind: "not_registered" };

  if (isExpired(event, now)) {
    // 截止佇列還沒觸發時順手封存。
    if (!event.closed_at) await closeEvent(event.id, now).catch((err) => console.error("[rsvp] 封存失敗：", err));
    return { kind: "expired", event, status };
  }

  const result = await recordEntry(event.team_id, event.id, player.id, status, source, now);
  if (result === "closed") return { kind: "expired", event, status };
  if (result === "locked") return { kind: "locked", event };
  if (result === "not_member") return { kind: "not_member", event };
  return { kind: "ok", event, status, counts: await countEntries(event.id, event.race_id) };
}

export type OpenEventForPlayer = EventSummary & { status: EntryStatus | null };

/** 這位成員所屬聯賽中，已發出通知且尚未截止的場次。 */
export async function listOpenEventsForPlayer(playerId: string, now: Date = new Date()) {
  return sql<OpenEventForPlayer[]>`
    SELECT e.id, e.team_id, e.race_id, r.name AS race_name, r.note, e.event_date::text AS event_date, e.start_time,
           e.deadline_at, e.closed_at, e.roster_token, en.status,
           ${eventMatchColumns()}
    FROM race_events e
    JOIN races r ON r.id = e.race_id
    JOIN race_players rp ON rp.race_id = e.race_id AND rp.player_id = ${playerId}
    LEFT JOIN entries en ON en.event_id = e.id AND en.player_id = ${playerId}
    ${eventMatchJoins()}
    WHERE e.closed_at IS NULL AND e.deadline_at > ${now} AND e.notified_at IS NOT NULL
    ORDER BY e.deadline_at`;
}
