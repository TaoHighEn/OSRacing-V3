import { lineupsExchanged, resultUploaded } from "./bot/match-messages";
import { matchEnterUrl } from "./match-access";
import type { MatchChange } from "./match-day";
import { getMatch, getMatchDetail } from "./matches";
import { describePush, pushToOfficers, type OfficerPush } from "./officers";

// 依 match-day.ts 回傳的變更，透過兩隊各自的 LINE 官方帳號通知隊長、副隊長。

export type TeamPush = OfficerPush & { team_name: string };
export type MatchNotice = "lineups" | "result" | "result_changed";

/** 傳給指定的隊伍（預設兩隊）。每隊收到的連結帶有自己的簽章，開啟後就能以該隊身分登記。 */
export async function notifyMatch(matchId: string, notice: MatchNotice, onlyTeams?: string[]): Promise<TeamPush[]> {
  const match = await getMatch(matchId);
  if (!match) return [];
  const detail = await getMatchDetail(match, "all");
  const teams = [
    { id: match.home_team_id, name: match.home_name },
    { id: match.away_team_id, name: match.away_name },
  ].filter((t) => !onlyTeams || onlyTeams.includes(t.id));
  return Promise.all(
    teams.map(async (team) => {
      const url = matchEnterUrl(match.sid, team.id);
      const message =
        notice === "lineups" ? lineupsExchanged(match, detail, url) : resultUploaded(match, detail, url, notice === "result_changed");
      return { team_name: team.name, ...(await pushToOfficers(team.id, [message])) };
    }),
  );
}

/** 推播失敗不影響已完成的登記，只回傳結果給畫面顯示。 */
export async function notifyChange(change: MatchChange): Promise<TeamPush[]> {
  try {
    if (change.exchanged) return await notifyMatch(change.matchId, "lineups");
    if (change.uploaded) return await notifyMatch(change.matchId, "result");
    if (change.voided.length > 0) return await notifyMatch(change.matchId, "result_changed", change.voided);
  } catch (err) {
    console.error(`[match] 賽事 ${change.matchId} 通知失敗：`, err);
    return [{ team_name: "兩隊", sent: [], failed: ["LINE 通知失敗"] }];
  }
  return [];
}

export function describeTeamPush(pushes: TeamPush[]): string {
  return pushes.map((p) => `${p.team_name} ${describePush(p)}`).join("；");
}
