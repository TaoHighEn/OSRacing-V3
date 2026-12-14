import { sql, type RaceEvent } from "./db";
import { eventMatchColumns, eventMatchJoins, type EventMatch } from "./matches";

export type EventView = RaceEvent & EventMatch & {
  race_name: string;
  note: string;
  yes: string[];
  no: string[];
  pending: string[];
};

type SnapshotMember = { label: string; status: "yes" | "no" | null };

type Row = RaceEvent & EventMatch & {
  race_name: string;
  note: string;
  snapshot: SnapshotMember[] | null;
  live_yes: string[];
  live_no: string[];
  live_pending: string[];
};

/**
 * 已封存的場次讀快照（誰在名單上、回覆什麼），未截止的讀即時資料。
 * 兩者的名稱都以 player id 讀成員目前的姓名與綽號，改名不影響名單。
 */
function toView(row: Row): EventView {
  const { snapshot, live_yes, live_no, live_pending, ...event } = row;
  if (!snapshot) return { ...event, yes: live_yes, no: live_no, pending: live_pending };
  const pick = (status: SnapshotMember["status"]) => snapshot.filter((m) => m.status === status).map((m) => m.label);
  return { ...event, yes: pick("yes"), no: pick("no"), pending: pick(null) };
}

function select(where: ReturnType<typeof sql>, order: ReturnType<typeof sql>, limit: number) {
  return sql<Row[]>`
    SELECT e.id, e.team_id, e.race_id, e.event_date::text AS event_date, e.roster_token, e.start_time,
      e.deadline_at, e.closed_at, e.notified_at, e.notify_error, e.recipients,
      COALESCE(r.name, e.roster->>'race_name', '') AS race_name,
      COALESCE(r.note, e.roster->>'note', '') AS note, ${eventMatchColumns()},
      CASE WHEN e.closed_at IS NOT NULL AND e.roster ? 'members' THEN (
        SELECT COALESCE(json_agg(json_build_object(
                 'label', COALESCE(player_label(p.name, p.nickname), m.value->>'label'),
                 'status', m.value->>'status') ORDER BY m.ordinality), '[]')
        FROM jsonb_array_elements(e.roster->'members') WITH ORDINALITY AS m
        LEFT JOIN players p ON p.id = NULLIF(m.value->>'id', '')::bigint AND p.team_id = e.team_id
      ) END AS snapshot,
      ARRAY(SELECT player_label(p.name, p.nickname) FROM race_players rp JOIN players p ON p.id = rp.player_id
            JOIN entries en ON en.event_id = e.id AND en.player_id = p.id AND en.status = 'yes'
            WHERE rp.race_id = e.race_id ORDER BY en.updated_at, p.id) AS live_yes,
      ARRAY(SELECT player_label(p.name, p.nickname) FROM race_players rp JOIN players p ON p.id = rp.player_id
            JOIN entries en ON en.event_id = e.id AND en.player_id = p.id AND en.status = 'no'
            WHERE rp.race_id = e.race_id ORDER BY en.updated_at, p.id) AS live_no,
      ARRAY(SELECT player_label(p.name, p.nickname) FROM race_players rp JOIN players p ON p.id = rp.player_id
            WHERE rp.race_id = e.race_id
              AND NOT EXISTS (SELECT 1 FROM entries en WHERE en.event_id = e.id AND en.player_id = p.id)
            ORDER BY p.name, p.id) AS live_pending
    FROM race_events e LEFT JOIN races r ON r.id = e.race_id ${eventMatchJoins()}
    WHERE ${where} ORDER BY ${order} LIMIT ${limit}`;
}

export async function listOpenEvents(teamId: string): Promise<EventView[]> {
  const rows = await select(sql`e.team_id = ${teamId} AND e.closed_at IS NULL`, sql`e.deadline_at, e.id`, 50);
  return rows.map(toView);
}

export async function listClosedEvents(teamId: string, limit = 30): Promise<EventView[]> {
  const rows = await select(sql`e.team_id = ${teamId} AND e.closed_at IS NOT NULL`, sql`e.event_date DESC, e.id`, limit);
  return rows.map(toView);
}

export async function listRaceEvents(teamId: string, raceId: string, limit = 10): Promise<EventView[]> {
  const rows = await select(sql`e.team_id = ${teamId} AND e.race_id = ${raceId}`, sql`e.event_date DESC`, limit);
  return rows.map(toView);
}

/** 公開名單頁：持有連結（LINE 通知裡的網址）就能看，不分隊伍。 */
export async function findEventByRosterToken(token: string): Promise<EventView | null> {
  const rows = await select(sql`e.roster_token = ${token}`, sql`e.id`, 1);
  return rows[0] ? toView(rows[0]) : null;
}
