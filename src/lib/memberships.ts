import { formatDate, taipeiNow } from "./dates";
import { playerLabel, sql, type Race } from "./db";

export type RequestStatus = "pending" | "approved" | "rejected";

export type RaceForUser = Race & {
  member: boolean;
  request_status: RequestStatus | null;
  member_count: number;
  /** 賽程上的下一場；尚未開賽或已打完時為 null。 */
  next_date: string | null;
  next_opponent: string | null;
};

/** 給 Bot 與 API：所有啟用中、還沒完賽的聯賽，以及這位成員在每個聯賽的狀態。 */
export async function listRacesForPlayer(teamId: string, playerId: string | null, now: Date = new Date()): Promise<RaceForUser[]> {
  return sql<RaceForUser[]>`
    SELECT r.id, r.team_id, r.league_id, r.notify_time, r.name, r.weekdays, r.start_time, r.signup_deadline, r.note, r.active,
      EXISTS (SELECT 1 FROM race_players rp WHERE rp.race_id = r.id AND rp.player_id = ${playerId}) AS member,
      (SELECT jr.status FROM race_join_requests jr WHERE jr.race_id = r.id AND jr.player_id = ${playerId}) AS request_status,
      (SELECT count(*)::int FROM race_players rp WHERE rp.race_id = r.id) AS member_count,
      next.next_date, next.next_opponent
    FROM races r JOIN leagues l ON l.id = r.league_id AND l.status <> 'finished'
    LEFT JOIN LATERAL (
      SELECT d.match_date::text AS next_date, o.name AS next_opponent
      FROM league_rounds d
      JOIN league_matches m ON m.round_id = d.id AND r.team_id IN (m.home_team_id, m.away_team_id)
      JOIN teams o ON o.id = CASE WHEN m.home_team_id = r.team_id THEN m.away_team_id ELSE m.home_team_id END
      WHERE d.league_id = r.league_id AND d.match_date >= ${taipeiNow(now).date}
      ORDER BY d.match_date LIMIT 1
    ) next ON TRUE
    WHERE r.team_id = ${teamId} AND r.active ORDER BY r.id`;
}

export type JoinResult =
  | { kind: "requested"; race: Pick<Race, "id" | "name"> }
  | { kind: "already_pending"; race: Pick<Race, "id" | "name"> }
  | { kind: "already_member"; race: Pick<Race, "id" | "name"> }
  | { kind: "not_found" };

/** 成員申請加入聯賽，等待隊長、副隊長、機器人擁有人（LINE）或主控台審核。被拒絕後可以再申請。 */
export async function requestJoin(teamId: string, playerId: string, raceId: string): Promise<JoinResult> {
  const [race] = await sql<{ id: string; name: string; member: boolean; status: RequestStatus | null }[]>`
    SELECT r.id, r.name,
      EXISTS (SELECT 1 FROM race_players rp WHERE rp.race_id = r.id AND rp.player_id = ${playerId}) AS member,
      (SELECT status FROM race_join_requests jr WHERE jr.race_id = r.id AND jr.player_id = ${playerId}) AS status
    FROM races r WHERE r.id = ${raceId} AND r.team_id = ${teamId} AND r.active`;
  if (!race) return { kind: "not_found" };
  const info = { id: race.id, name: race.name };
  if (race.member) return { kind: "already_member", race: info };
  if (race.status === "pending") return { kind: "already_pending", race: info };
  await sql`
    INSERT INTO race_join_requests (race_id, player_id, status, requested_at, decided_at)
    VALUES (${raceId}, ${playerId}, 'pending', now(), NULL)
    ON CONFLICT (race_id, player_id) DO UPDATE SET status = 'pending', requested_at = now(), decided_at = NULL`;
  return { kind: "requested", race: info };
}

/** 成員退出聯賽，或撤回尚未審核的申請。 */
export async function leaveRace(teamId: string, playerId: string, raceId: string): Promise<string | null> {
  const [race] = await sql<{ name: string }[]>`SELECT name FROM races WHERE id = ${raceId} AND team_id = ${teamId}`;
  if (!race) return null;
  await sql.begin(async (tx) => {
    await tx`DELETE FROM race_players WHERE race_id = ${raceId} AND player_id = ${playerId}`;
    await tx`DELETE FROM race_join_requests WHERE race_id = ${raceId} AND player_id = ${playerId}`;
  });
  return race.name;
}

export type Decision = { raceName: string; playerName: string; lineUserId: string | null; followed: boolean };

/**
 * 審核聯賽申請（主控台或 LINE）。核准會把成員加入聯賽。by：決定的人，例如「隊長 王小明」或「主控台」。
 * 回傳通知對象；申請不存在或已處理則回傳 null（同時按下時只有一個人會成功）。
 */
export async function decideRequest(teamId: string, raceId: string, playerId: string, approve: boolean, by = "主控台"): Promise<Decision | null> {
  return sql.begin(async (tx) => {
    const [row] = await tx<{ race_name: string; name: string; nickname: string; line_user_id: string | null; line_followed: boolean }[]>`
      UPDATE race_join_requests jr
      SET status = ${approve ? "approved" : "rejected"}, decided_at = now(), decided_by = ${by}
      FROM races r, players p
      WHERE jr.race_id = ${raceId} AND jr.player_id = ${playerId} AND jr.status = 'pending'
        AND r.id = jr.race_id AND p.id = jr.player_id AND r.team_id = ${teamId} AND p.team_id = ${teamId}
      RETURNING r.name AS race_name, p.name, p.nickname, p.line_user_id, p.line_followed`;
    if (!row) return null;
    if (approve) {
      await tx`INSERT INTO race_players (race_id, player_id) VALUES (${raceId}, ${playerId}) ON CONFLICT DO NOTHING`;
    }
    return { raceName: row.race_name, playerName: playerLabel(row), lineUserId: row.line_user_id, followed: row.line_followed };
  });
}

export type RequestInfo = {
  race_name: string;
  name: string;
  nickname: string;
  line_display_name: string;
  status: RequestStatus;
  decided_by: string;
  requested_at: Date;
  notified_line_user_ids: string[];
};

/** 本隊的一筆聯賽申請；撤回後就找不到。 */
export async function getRequestInfo(teamId: string, raceId: string, playerId: string): Promise<RequestInfo | null> {
  const [row] = await sql<RequestInfo[]>`
    SELECT r.name AS race_name, p.name, p.nickname, p.line_display_name, jr.status, jr.decided_by, jr.requested_at, jr.notified_line_user_ids
    FROM race_join_requests jr JOIN races r ON r.id = jr.race_id JOIN players p ON p.id = jr.player_id
    WHERE jr.race_id = ${raceId} AND jr.player_id = ${playerId} AND r.team_id = ${teamId} AND p.team_id = ${teamId}`;
  return row ?? null;
}

export type PendingRequest = {
  race_id: string;
  race_name: string;
  player_id: string;
  name: string;
  nickname: string;
  line_display_name: string;
  requested_at: Date;
};

export function listPendingRequests(teamId: string) {
  return sql<PendingRequest[]>`
    SELECT jr.race_id, r.name AS race_name, jr.player_id, p.name, p.nickname, p.line_display_name, jr.requested_at
    FROM race_join_requests jr
    JOIN races r ON r.id = jr.race_id
    JOIN players p ON p.id = jr.player_id
    WHERE jr.status = 'pending' AND r.team_id = ${teamId}
    ORDER BY jr.requested_at`;
}

export async function countPendingRequests(teamId: string): Promise<number> {
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM race_join_requests jr JOIN races r ON r.id = jr.race_id
    WHERE jr.status = 'pending' AND r.team_id = ${teamId}`;
  return n;
}

export function describeNext(race: Pick<RaceForUser, "next_date" | "start_time">): string {
  return race.next_date ? `${formatDate(race.next_date)} ${race.start_time}` : "尚未排定";
}
