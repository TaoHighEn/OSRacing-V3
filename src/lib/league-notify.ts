import { leagueStarted, type LeagueStartedInfo } from "./bot/match-messages";
import { eventDeadline, taipeiNow } from "./dates";
import { sql } from "./db";
import { formatLabel } from "./matches";
import type { TeamPush } from "./match-notify";
import { pushToOfficers } from "./officers";
import type { LeagueFormat } from "./schedule";

// 開賽通知：系統管理員按下開賽後，透過各隊自己的 LINE 官方帳號通知隊長、副隊長（沒有隊長時由機器人擁有人代理）。
// 訊息只放聯賽概要與本隊第一場，不列比賽項目，避免在 LINE 裡太長。

type LeagueRow = { name: string; weekdays: number[]; start_time: string; format: LeagueFormat | null; hc_enabled: boolean };
type TeamRow = { team_id: string; team_name: string; notify_time: string; signup_deadline: string | null };
type FirstMatch = {
  match_date: string;
  round_no: number;
  home_team_id: string;
  home_name: string;
  away_name: string;
  venue_name: string | null;
  venue_address: string | null;
};

/** 發送開賽通知。各隊獨立發送，失敗不丟例外，結果交給畫面顯示。 */
export async function notifyLeagueStarted(leagueId: string): Promise<TeamPush[]> {
  const [league] = await sql<LeagueRow[]>`
    SELECT name, weekdays, start_time, format, hc_enabled FROM leagues WHERE id = ${leagueId} AND status = 'active'`;
  if (!league) return [];
  const [range] = await sql<{ first: string; last: string; rounds: number }[]>`
    SELECT min(match_date)::text AS first, max(match_date)::text AS last, count(*)::int AS rounds
    FROM league_rounds WHERE league_id = ${leagueId}`;
  const teams = await sql<TeamRow[]>`
    SELECT r.team_id, t.name AS team_name, r.notify_time, r.signup_deadline
    FROM races r JOIN teams t ON t.id = r.team_id
    WHERE r.league_id = ${leagueId} AND r.active AND t.disabled_at IS NULL ORDER BY r.team_id`;

  return Promise.all(
    teams.map(async (team): Promise<TeamPush> => {
      try {
        const [first] = await sql<FirstMatch[]>`
          SELECT d.match_date::text AS match_date, d.round_no, m.home_team_id, h.name AS home_name, a.name AS away_name,
                 h.venue_name, h.venue_address
          FROM league_rounds d
          JOIN league_matches m ON m.round_id = d.id AND ${team.team_id} IN (m.home_team_id, m.away_team_id)
          JOIN teams h ON h.id = m.home_team_id
          JOIN teams a ON a.id = m.away_team_id
          WHERE d.league_id = ${leagueId} ORDER BY d.match_date LIMIT 1`;
        const info: LeagueStartedInfo = {
          leagueName: league.name,
          teamName: team.team_name,
          format: formatLabel(league.format),
          firstDate: range.first,
          lastDate: range.last,
          rounds: range.rounds,
          weekdays: league.weekdays,
          startTime: league.start_time,
          notifyTime: team.notify_time,
          deadline: deadlineText(range.first, league.start_time, team.signup_deadline),
          handicap: league.hc_enabled,
          teamCount: teams.length,
          firstMatch: first
            ? {
                date: first.match_date,
                roundNo: first.round_no,
                home: first.home_team_id === team.team_id,
                opponent: first.home_team_id === team.team_id ? first.away_name : first.home_name,
                venue: first,
              }
            : null,
        };
        return { team_name: team.team_name, ...(await pushToOfficers(team.team_id, [leagueStarted(info)])) };
      } catch (err) {
        console.error(`[league] 聯賽 ${leagueId} 隊伍 ${team.team_id} 開賽通知失敗：`, err);
        return { team_name: team.team_name, sent: [], failed: ["LINE 通知失敗"] };
      }
    }),
  );
}

/** 登記截止的顯示文字：有設定就用設定值，沒有就是開賽前 30 分鐘。 */
function deadlineText(date: string, startTime: string, signupDeadline: string | null): string {
  if (signupDeadline) return signupDeadline;
  return `${taipeiNow(eventDeadline(date, startTime, null)).time}（開賽前 30 分鐘）`;
}
