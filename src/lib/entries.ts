import { sql } from "./db";

export type EntryStatus = "yes" | "no";
export type EntrySource = "line" | "api" | "admin";

export type EventPlayer = {
  id: string;
  label: string;
  has_line: boolean;
  status: EntryStatus | null;
  source: string | null;
  updated_at: Date | null;
};

/** 名單以 player id 關聯，名稱一律讀成員目前的資料。 */
export function listEventPlayers(eventId: string, raceId: string | null) {
  return sql<EventPlayer[]>`
    SELECT p.id, player_label(p.name, p.nickname) AS label, (p.line_user_id IS NOT NULL) AS has_line,
           en.status, en.source, en.updated_at
    FROM race_players rp
    JOIN players p ON p.id = rp.player_id
    LEFT JOIN entries en ON en.event_id = ${eventId} AND en.player_id = p.id
    WHERE rp.race_id = ${raceId}
    ORDER BY en.updated_at NULLS LAST, p.name, p.id`;
}

/** locked：雙方都已送出當日出賽人員（排賽已交換），當日名單不能再修改。 */
export type RecordResult = "ok" | "closed" | "locked" | "not_member";

export const LINEUP_LOCKED_TEXT = "雙方都已送出當日出賽人員，當日名單不能再修改；需要換人請洽系統管理員退回排賽";

/**
 * 寫入參加回覆。
 * 鎖定場次與封存互斥，並在鎖內重新檢查截止，截止那一刻送出的也不會改到快照。
 * 對應的賽事已交換排賽（雙方都送出出賽人員）後，當日名單固定，不再接受修改。
 */
export async function recordEntry(
  teamId: string,
  eventId: string,
  playerId: string,
  status: EntryStatus,
  source: EntrySource,
  now: Date = new Date(),
): Promise<RecordResult> {
  return sql.begin(async (tx) => {
    const [event] = await tx<{ race_id: string; match_id: string | null }[]>`
      SELECT race_id, match_id FROM race_events
      WHERE id = ${eventId} AND team_id = ${teamId} AND closed_at IS NULL AND deadline_at > ${now}
      FOR UPDATE`;
    if (!event) return "closed";
    if (event.match_id) {
      const [match] = await tx<{ exchanged: boolean }[]>`
        SELECT (lineups_exchanged_at IS NOT NULL OR status <> 'scheduled') AS exchanged FROM league_matches WHERE id = ${event.match_id}`;
      if (match?.exchanged) return "locked";
    }
    // 只接受這個聯賽的成員。
    const written = await tx`
      INSERT INTO entries (event_id, player_id, status, source)
      SELECT ${eventId}, rp.player_id, ${status}, ${source}
      FROM race_players rp
      WHERE rp.race_id = ${event.race_id} AND rp.player_id = ${playerId}
      ON CONFLICT (event_id, player_id)
      DO UPDATE SET status = EXCLUDED.status, source = EXCLUDED.source, updated_at = now()
      RETURNING player_id`;
    return written.length > 0 ? "ok" : "not_member";
  });
}
