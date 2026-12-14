import { sql } from "./db";

// 成員介紹：只有姓名、綽號、備註與統計，不含 LINE ID、LINE 名稱。

export type MemberSummary = {
  id: string;
  team_id: string;
  team_name: string;
  name: string;
  nickname: string;
  note: string;
  level: string;
  leagues: string[];
  attended: number;
  last_attended: string | null;
};

/** 出賽次數只算已截止、且回覆「參加」的場次。 */
function select(where: ReturnType<typeof sql>) {
  return sql<MemberSummary[]>`
    SELECT p.id, p.team_id, t.name AS team_name, p.name, p.nickname, p.note, p.level,
      ARRAY(SELECT r.name FROM race_players rp JOIN races r ON r.id = rp.race_id
            WHERE rp.player_id = p.id AND r.active ORDER BY r.id) AS leagues,
      (SELECT count(*)::int FROM entries en JOIN race_events e ON e.id = en.event_id
        WHERE en.player_id = p.id AND en.status = 'yes' AND e.closed_at IS NOT NULL) AS attended,
      (SELECT max(e.event_date)::text FROM entries en JOIN race_events e ON e.id = en.event_id
        WHERE en.player_id = p.id AND en.status = 'yes' AND e.closed_at IS NOT NULL) AS last_attended
    FROM players p JOIN teams t ON t.id = p.team_id
    WHERE ${where}
    ORDER BY attended DESC, p.name, p.id`;
}

export function listMembers(teamId: string) {
  return select(sql`p.team_id = ${teamId}`);
}

export type AttendedEvent = { race: string; event_date: string; start_time: string };

export type MemberDetail = MemberSummary & { events: AttendedEvent[]; upcoming: AttendedEvent[] };

/** 任一隊伍的成員。是否顯示場次清單由呼叫端依隊伍決定。 */
export async function getMember(id: string, limit = 10): Promise<MemberDetail | null> {
  if (!/^\d+$/.test(id)) return null;
  const [member] = await select(sql`p.id = ${id}`);
  if (!member) return null;
  const [events, upcoming] = await Promise.all([
    sql<AttendedEvent[]>`
      SELECT COALESCE(r.name, e.roster->>'race_name', '') AS race, e.event_date::text AS event_date, e.start_time
      FROM entries en JOIN race_events e ON e.id = en.event_id LEFT JOIN races r ON r.id = e.race_id
      WHERE en.player_id = ${id} AND en.status = 'yes' AND e.closed_at IS NOT NULL
      ORDER BY e.event_date DESC, e.id DESC LIMIT ${limit}`,
    sql<AttendedEvent[]>`
      SELECT r.name AS race, e.event_date::text AS event_date, e.start_time
      FROM entries en JOIN race_events e ON e.id = en.event_id JOIN races r ON r.id = e.race_id
      WHERE en.player_id = ${id} AND en.status = 'yes' AND e.closed_at IS NULL
      ORDER BY e.deadline_at`,
  ]);
  return { ...member, events, upcoming };
}
