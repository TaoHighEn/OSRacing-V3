import { randomBytes } from "node:crypto";
import { isValidDate, taipeiNow } from "./dates";
import { sql } from "./db";
import { listOfficers } from "./officers";
import { generateRounds, isLeagueFormat, matchDates, type LeagueFormat, type Rng } from "./schedule";

// 聯賽狀態：待開賽（pending）→ 開賽（active）→ 完賽（finished）。
// 開賽時一次產生完整賽程，之後不能更換（資料庫觸發器也會擋）。全部賽事都列入歷史時自動完賽，也可以由系統管理員手動完賽。

export type StartInput = { format: LeagueFormat; startDate: string; skipDates: string[] };

export function parseStart(formData: FormData): StartInput | { error: string } {
  const format = String(formData.get("format") ?? "");
  const startDate = String(formData.get("start_date") ?? "").trim();
  const skipDates = String(formData.get("skip_dates") ?? "")
    .split(/[\s,、，]+/)
    .filter(Boolean)
    .map((d) => d.replaceAll("/", "-"));
  if (!isLeagueFormat(format)) return { error: "請選擇單循環或雙循環" };
  if (!isValidDate(startDate)) return { error: "請選擇開始日期" };
  if (startDate < taipeiNow().date) return { error: "開始日期不可早於今天" };
  const bad = skipDates.find((d) => !isValidDate(d));
  if (bad) return { error: `休賽日「${bad}」格式不正確，請用 YYYY-MM-DD` };
  return { format, startDate, skipDates };
}

export type StartCandidate = {
  race_id: string;
  team_id: string;
  team_name: string;
  active: boolean;
  members: number;
  line_configured: boolean;
  venue_address: string;
  /** 收得到 LINE 通知的隊長、副隊長。 */
  officers: string[];
};

/** 已參加的隊伍與開賽前的準備狀況。停用的隊伍不會排進賽程。 */
export async function listStartCandidates(leagueId: string): Promise<StartCandidate[]> {
  const rows = await sql<Omit<StartCandidate, "officers">[]>`
    SELECT r.id AS race_id, r.team_id, t.name AS team_name, (r.active AND t.disabled_at IS NULL) AS active, t.venue_address,
      (SELECT count(*)::int FROM race_players rp WHERE rp.race_id = r.id) AS members,
      (t.line_token_enc IS NOT NULL AND t.line_secret_enc IS NOT NULL) AS line_configured
    FROM races r JOIN teams t ON t.id = r.team_id
    WHERE r.league_id = ${leagueId} ORDER BY t.id`;
  return Promise.all(
    rows.map(async (row) => {
      const officers = await listOfficers(row.team_id);
      return { ...row, officers: officers.filter((o) => o.reachable).map((o) => o.label) };
    }),
  );
}

export type StartResult = { teams: number; rounds: number; matches: number; firstDate: string; lastDate: string };

/** 開賽：鎖定參加的隊伍、產生賽程。不符合條件時丟出說明文字，不會留下任何資料。 */
export async function startLeague(leagueId: string, input: StartInput, rng?: Rng): Promise<StartResult> {
  return sql.begin(async (tx) => {
    const [league] = await tx<{ status: string; weekdays: number[] }[]>`
      SELECT status, weekdays FROM leagues WHERE id = ${leagueId} FOR UPDATE`;
    if (!league) throw new Error("找不到聯賽");
    if (league.status !== "pending") throw new Error("這個聯賽已經開賽，賽程不能重新產生");
    const items = await tx`SELECT 1 FROM league_items WHERE league_id = ${leagueId} LIMIT 1`;
    if (items.length === 0) throw new Error("請先新增比賽項目再開賽");
    const teams = await tx<{ team_id: string }[]>`
      SELECT r.team_id FROM races r JOIN teams t ON t.id = r.team_id
      WHERE r.league_id = ${leagueId} AND r.active AND t.disabled_at IS NULL ORDER BY r.team_id`;
    const rounds = generateRounds(input.format, teams.map((t) => t.team_id), rng);
    const dates = matchDates(league.weekdays, input.startDate, rounds.length, input.skipDates);

    const roundRows = await tx<{ id: string; round_no: number }[]>`
      INSERT INTO league_rounds ${tx(dates.map((match_date, i) => ({ league_id: leagueId, round_no: i + 1, match_date })))}
      RETURNING id, round_no`;
    const roundId = new Map(roundRows.map((r) => [r.round_no, r.id]));
    const matches = rounds.flatMap((round, i) =>
      round.map(([home, away]) => ({
        round_id: roundId.get(i + 1)!,
        home_team_id: home,
        away_team_id: away,
        scorer_team_id: home, // 預設由主隊隊長登記勝敗，客隊可以接手
        sid: randomBytes(12).toString("base64url"),
      })),
    );
    await tx`INSERT INTO league_matches ${tx(matches)}`;
    await tx`UPDATE leagues SET status = 'active', format = ${input.format}, started_at = now() WHERE id = ${leagueId}`;
    return { teams: teams.length, rounds: rounds.length, matches: matches.length, firstDate: dates[0], lastDate: dates[dates.length - 1] };
  });
}

/** 系統管理員手動完賽（例如有賽事無法補賽）。未完成的賽事保留目前的紀錄，不能再登記。 */
export async function finishLeague(leagueId: string): Promise<boolean> {
  const rows = await sql`
    UPDATE leagues SET status = 'finished', finished_at = now() WHERE id = ${leagueId} AND status = 'active' RETURNING id`;
  return rows.length > 0;
}
