import { randomBytes } from "node:crypto";
import { eventNotice, eventReminder } from "./bot/messages";
import { scheduleClose } from "./close";
import { dailySendInstant, eventDeadline, formatDate, nextOccurrence, taipeiNow, weekdayOf } from "./dates";
import { listByeDates, sql, type Race, type RaceEvent } from "./db";
import { multicast } from "./line";
import { getLineChannel } from "./teams";
import { getEventSummary, type EventSummary } from "./rsvp";

// 函式而非常數：sql 在第一次使用時才連線，模組載入（建置）時不可以碰資料庫。
const eventColumns = () => sql`
  id, team_id, race_id, event_date::text AS event_date, roster_token, start_time, deadline_at,
  closed_at, notified_at, notify_error, recipients`;

async function ensureEvent(race: Race, date: string): Promise<RaceEvent> {
  // signup_token 是舊版報名連結留下的欄位，仍為必填，填亂數即可。
  const signupToken = randomBytes(16).toString("base64url");
  const rosterToken = randomBytes(16).toString("base64url");
  const deadline = eventDeadline(date, race.start_time, race.signup_deadline);
  // DO UPDATE 為空操作，只為了在已存在時也能取回該列。
  const [event] = await sql<RaceEvent[]>`
    INSERT INTO race_events (team_id, race_id, event_date, signup_token, roster_token, start_time, deadline_at)
    VALUES (${race.team_id}, ${race.id}, ${date}, ${signupToken}, ${rosterToken}, ${race.start_time}, ${deadline})
    ON CONFLICT (race_id, event_date) DO UPDATE SET race_id = EXCLUDED.race_id
    RETURNING ${eventColumns()}`;
  return event;
}

/** 可收到通知的成員：已用 LINE 註冊、沒有封鎖 Bot。onlyPending 時只取尚未回覆的。 */
async function recipients(eventId: string, raceId: string, onlyPending: boolean): Promise<string[]> {
  const rows = await sql<{ line_user_id: string }[]>`
    SELECT p.line_user_id
    FROM race_players rp
    JOIN players p ON p.id = rp.player_id
    WHERE rp.race_id = ${raceId} AND p.line_user_id IS NOT NULL AND p.line_followed
      AND (${!onlyPending} OR NOT EXISTS (
        SELECT 1 FROM entries en WHERE en.event_id = ${eventId} AND en.player_id = p.id))`;
  return rows.map((r) => r.line_user_id);
}

async function summaryOf(eventId: string): Promise<EventSummary> {
  const summary = await getEventSummary(eventId);
  if (!summary) throw new Error("找不到場次");
  return summary;
}

/** 發送比賽通知給聯賽成員。失敗時還原發送紀錄並丟出例外。 */
async function send(event: RaceEvent, raceId: string): Promise<number> {
  try {
    const to = await recipients(event.id, raceId, false);
    if (to.length === 0) throw new Error("沒有可通知的成員（成員需先在 LINE Bot 註冊，且未封鎖 Bot）");
    await multicast(await getLineChannel(event.team_id), to, [eventNotice(await summaryOf(event.id))]);
    await sql`
      UPDATE race_events SET notified_at = now(), notify_error = NULL, recipients = ${to.length}
      WHERE id = ${event.id}`;
    return to.length;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 還原成發送前的值：首次失敗會釋放搶佔；重送失敗則保留上次成功的發送紀錄。
    await sql`
      UPDATE race_events SET notified_at = ${event.notified_at}, notify_error = ${message}
      WHERE id = ${event.id}`;
    throw err;
  }
}

/** 提醒尚未回覆的成員。回傳提醒人數。 */
export async function remindPending(teamId: string, eventId: string, now: Date = new Date()): Promise<number> {
  const [event] = await sql<RaceEvent[]>`SELECT ${eventColumns()} FROM race_events WHERE id = ${eventId} AND team_id = ${teamId}`;
  if (!event || event.closed_at || event.deadline_at <= now) throw new Error("這一場已截止");
  if (!event.race_id) throw new Error("找不到聯賽");
  const to = await recipients(event.id, event.race_id, true);
  if (to.length === 0) throw new Error("所有可通知的成員都已回覆");
  await multicast(await getLineChannel(teamId), to, [event.notified_at ? eventReminder(await summaryOf(event.id)) : eventNotice(await summaryOf(event.id))]);
  await sql`UPDATE race_events SET notified_at = COALESCE(notified_at, now()), notify_error = NULL WHERE id = ${event.id}`;
  return to.length;
}

export type NotifyResult = {
  race: string;
  date: string;
  status: "sent" | "already_sent" | "not_yet" | "no_recipients" | "deadline_passed" | "failed";
  recipients?: number;
  error?: string;
};

/**
 * 通知今天有比賽、且不是輪空日的聯賽（所有隊伍，或只限 teamId）。
 * 每隊在自己設定的登記開始時間（notify_time）之後才發送；時鐘晚醒或補發時，只要還沒截止就照發。
 * 重複觸發不會重複發送。
 */
export async function notifyToday(now: Date = new Date(), teamId?: string): Promise<NotifyResult[]> {
  const today = taipeiNow(now).date;
  const races = await sql<Race[]>`
    SELECT r.id, r.team_id, r.league_id, r.notify_time, r.name, r.weekdays, r.start_time, r.signup_deadline, r.note, r.active
    FROM races r
    WHERE r.active AND (${teamId ?? null}::bigint IS NULL OR r.team_id = ${teamId ?? null}) AND ${weekdayOf(today)} = ANY(r.weekdays)
      AND NOT EXISTS (SELECT 1 FROM race_bye_dates b WHERE b.race_id = r.id AND b.bye_date = ${today})
    ORDER BY r.id`;

  const results: NotifyResult[] = [];
  for (const race of races) {
    const base = { race: race.name, date: today };

    if (dailySendInstant(today, race.notify_time) > now) {
      results.push({ ...base, status: "not_yet" });
      continue;
    }

    if (eventDeadline(today, race.start_time, race.signup_deadline) <= now) {
      results.push({ ...base, status: "deadline_passed" });
      continue;
    }

    const [{ count }] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM race_players rp JOIN players p ON p.id = rp.player_id
      WHERE rp.race_id = ${race.id} AND p.line_user_id IS NOT NULL AND p.line_followed`;
    if (count === 0) {
      results.push({ ...base, status: "no_recipients" });
      continue;
    }

    const event = await ensureEvent(race, today);
    // 先搶佔再發送，同時觸發時只有一方會拿到這一列；發送失敗時 send() 會釋放。
    const claimed = await sql`
      UPDATE race_events SET notified_at = now()
      WHERE id = ${event.id} AND notified_at IS NULL AND closed_at IS NULL
      RETURNING id`;
    if (claimed.length === 0) {
      results.push({ ...base, status: "already_sent" });
      continue;
    }

    await scheduleClose(event.id, event.deadline_at, now);
    try {
      const n = await send(event, race.id);
      results.push({ ...base, status: "sent", recipients: n });
    } catch (err) {
      results.push({ ...base, status: "failed", error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

/** 後台手動發送：建立（或沿用）最近一場，通知所有成員。回傳日期與人數。 */
export async function sendNextEvent(teamId: string, raceId: string, now: Date = new Date()): Promise<{ date: string; recipients: number }> {
  const [race] = await sql<Race[]>`
    SELECT id, team_id, league_id, notify_time, name, weekdays, start_time, signup_deadline, note, active FROM races
    WHERE id = ${raceId} AND team_id = ${teamId}`;
  if (!race) throw new Error("找不到聯賽");
  const date = nextOccurrence(race.weekdays, race.start_time, race.signup_deadline, await listByeDates(race.id), now);
  const event = await ensureEvent(race, date);
  // 延後截止時間不會重開已封存的場次。
  if (event.closed_at) throw new Error(`${formatDate(date)} 這一場已截止封存`);
  await scheduleClose(event.id, event.deadline_at, now);
  return { date, recipients: await send(event, race.id) };
}
