import { listTeamApplications } from "./accounts";
import { decideAndNotify } from "./application-flow";
import { sql } from "./db";
import { validateVenue } from "./officers";
import { normalizeLogin, validateLogin, validateTeamName } from "./teams";

// 系統管理員對隊伍的管理：修改資料、停用與恢復。
// 「刪除」一律是停用（teams.disabled_at）：資料全部保留，歷史賽事仍看得到隊名。停用期間：
// - 隊伍不能登入主控台，也不能用先前的 LINE 連結登記當日賽事。
// - 官方帳號不回覆、不發送任何通知；玩家看不到這一隊，隊員可以改申請別隊。
// - 待開賽的聯賽開賽時不排入；已開賽的賽程固定，不會移除。

export type TeamInfoInput = { name: string; login: string; venueName: string; venueAddress: string };

/** 回傳錯誤訊息，成功回傳 null。 */
export async function updateTeamInfo(teamId: string, input: TeamInfoInput): Promise<string | null> {
  const login = normalizeLogin(input.login);
  const error = validateTeamName(input.name) ?? validateLogin(login) ?? validateVenue(input.venueName, input.venueAddress);
  if (error) return error;
  try {
    const rows = await sql`
      UPDATE teams SET name = ${input.name}, login = ${login}, venue_name = ${input.venueName}, venue_address = ${input.venueAddress}
      WHERE id = ${teamId} RETURNING id`;
    return rows.length > 0 ? null : "找不到隊伍";
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return "這個帳號已被其他隊伍使用";
    throw err;
  }
}

/** 開賽中的聯賽裡，這一隊還沒列入歷史的賽事數。 */
export async function countUnfinishedMatches(teamId: string): Promise<number> {
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM league_matches m
    JOIN league_rounds d ON d.id = m.round_id
    JOIN leagues l ON l.id = d.league_id AND l.status = 'active'
    WHERE m.status <> 'confirmed' AND ${teamId} IN (m.home_team_id, m.away_team_id)`;
  return n;
}

/** 停用隊伍，並婉拒所有待確認的入隊申請（通知申請人改選別隊）。已停用回傳 null。 */
export async function disableTeam(teamId: string): Promise<{ rejected: number } | null> {
  const [team] = await sql<{ id: string; name: string }[]>`
    UPDATE teams SET disabled_at = now() WHERE id = ${teamId} AND disabled_at IS NULL RETURNING id, name`;
  if (!team) return null;
  const pending = await listTeamApplications(team.id, ["pending"], 1000);
  for (const app of pending) await decideAndNotify(team, app.id, false, "系統管理員（隊伍停用）");
  return { rejected: pending.length };
}

export async function enableTeam(teamId: string): Promise<boolean> {
  const rows = await sql`UPDATE teams SET disabled_at = NULL WHERE id = ${teamId} AND disabled_at IS NOT NULL RETURNING id`;
  return rows.length > 0;
}
