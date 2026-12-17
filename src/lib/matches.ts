import { taipeiNow } from "./dates";
import { sql } from "./db";
import { describeHandicap } from "./handicap/calc";
import { gameLabel, gameNoLabel, gameStates, itemWinner, type GameState } from "./item-games";
import { SCHEDULERS } from "./schedule";

// 賽程與戰績的查詢。修改一律走 match-day.ts。主店地址都由主隊（teams）關聯查詢，不存在賽程裡。

export type MatchStatus = "scheduled" | "ready" | "review" | "confirmed";
export const MATCH_STATUS: Record<MatchStatus, { label: string; tone: string }> = {
  scheduled: { label: "等待排賽", tone: "pending" },
  ready: { label: "比賽中", tone: "yes" },
  review: { label: "等待雙方確認", tone: "pending" },
  confirmed: { label: "歷史賽事", tone: "no" },
};

export type Match = {
  id: string;
  sid: string;
  league_id: string;
  league_name: string;
  round_no: number;
  match_date: string;
  start_time: string;
  status: MatchStatus;
  scorer_team_id: string;
  revision: number;
  home_team_id: string;
  home_name: string;
  away_team_id: string;
  away_name: string;
  venue_name: string;
  venue_address: string;
  home_submitted: boolean;
  away_submitted: boolean;
  home_wins: number;
  away_wins: number;
  games_total: number;
  lineups_exchanged_at: Date | null;
  submitted_at: Date | null;
  confirmed_at: Date | null;
};

type Fragment = ReturnType<typeof sql>;

function select(where: Fragment, order: Fragment, limit = 1000) {
  return sql<Match[]>`
    SELECT m.id, m.sid, l.id AS league_id, l.name AS league_name, d.round_no, d.match_date::text AS match_date, l.start_time,
      m.status, m.scorer_team_id, m.revision, m.home_team_id, hm.name AS home_name, m.away_team_id, aw.name AS away_name,
      hm.venue_name, hm.venue_address,
      EXISTS (SELECT 1 FROM match_lineups ml WHERE ml.match_id = m.id AND ml.team_id = m.home_team_id) AS home_submitted,
      EXISTS (SELECT 1 FROM match_lineups ml WHERE ml.match_id = m.id AND ml.team_id = m.away_team_id) AS away_submitted,
      (SELECT count(*)::int FROM match_item_winners w WHERE w.match_id = m.id AND w.winner_team_id = m.home_team_id) AS home_wins,
      (SELECT count(*)::int FROM match_item_winners w WHERE w.match_id = m.id AND w.winner_team_id = m.away_team_id) AS away_wins,
      (SELECT count(*)::int FROM league_items i WHERE i.league_id = l.id) AS games_total,
      m.lineups_exchanged_at, m.submitted_at, m.confirmed_at
    FROM league_matches m
    JOIN league_rounds d ON d.id = m.round_id
    JOIN leagues l ON l.id = d.league_id
    JOIN teams hm ON hm.id = m.home_team_id
    JOIN teams aw ON aw.id = m.away_team_id
    WHERE ${where} ORDER BY ${order} LIMIT ${limit}`;
}

const byDate = (): Fragment => sql`d.match_date, l.id, m.id`;
const newestFirst = (): Fragment => sql`d.match_date DESC, l.id, m.id`;

export function listLeagueMatches(leagueId: string) {
  return select(sql`l.id = ${leagueId}`, byDate());
}

/** 本隊在某聯賽的全部賽程。 */
export function listRaceMatches(teamId: string, leagueId: string) {
  return select(sql`l.id = ${leagueId} AND ${teamId} IN (m.home_team_id, m.away_team_id)`, byDate());
}

/** 本隊還沒列入歷史的賽事（含日期已過、還沒確認的）。 */
export function listTeamOpenMatches(teamId: string, limit = 100) {
  return select(sql`${teamId} IN (m.home_team_id, m.away_team_id) AND m.status <> 'confirmed' AND l.status = 'active'`, byDate(), limit);
}

export function listTeamHistory(teamId: string, limit = 100) {
  return select(sql`${teamId} IN (m.home_team_id, m.away_team_id) AND m.status = 'confirmed'`, newestFirst(), limit);
}

export type MatchFilter = "today" | "open" | "review" | "history";

/** 系統管理員的賽事總表。 */
export function listAllMatches(filter: MatchFilter, limit = 300) {
  switch (filter) {
    case "today":
      return select(sql`d.match_date = ${taipeiNow().date}`, byDate(), limit);
    case "open":
      return select(sql`m.status IN ('scheduled', 'ready')`, byDate(), limit);
    case "review":
      return select(sql`m.status = 'review'`, byDate(), limit);
    case "history":
      return select(sql`m.status = 'confirmed'`, newestFirst(), limit);
  }
}

export async function getMatch(id: string): Promise<Match | null> {
  if (!/^\d+$/.test(id)) return null;
  return (await select(sql`m.id = ${id}`, byDate(), 1))[0] ?? null;
}

export async function getMatchBySid(sid: string): Promise<Match | null> {
  return (await select(sql`m.sid = ${sid}`, byDate(), 1))[0] ?? null;
}

// ---- 單場明細（排賽、勝敗、Award、確認） -----------------------------------------

/**
 * handicap：一局只有一場時的起始分數（例如「461」「3 Mark + 45 分」）；一局有多場時看各場的 handicaps。
 * 聯賽沒開讓分或項目不讓分時為 null。team_game：團體賽，同隊選手共用同一個起始分數。
 */
export type MatchPlayer = { team_id: string; item_id: string; slot: number; player_id: string | null; label: string; handicap: string | null; team_game: boolean };
export type MatchAward = { id: string; team_id: string; item_id: string; player_id: string | null; label: string; award_code: string; mark_value: number | null; times: number };

/** 一局中的一場。label：「第 1 場」「加賽」；name：「701（雪分）」；handicaps：這一場各選手的讓分。 */
export type MatchLeg = {
  game_no: number;
  label: string;
  name: string;
  winner_team_id: string | null;
  state: GameState;
  handicaps: { team_id: string; slot: number; text: string; team_game: boolean }[];
};

/** 一局（聯賽的一個比賽項目）。winner_team_id：依各場勝敗算出的這一局勝隊。 */
export type MatchGame = {
  item_id: string;
  name: string;
  slots: number;
  winner_team_id: string | null;
  legs: MatchLeg[];
  players: MatchPlayer[];
  awards: MatchAward[];
};

export type MatchDetail = { games: MatchGame[]; confirmed_teams: string[] };

/**
 * 單場的完整內容。兩隊都送出排賽（exchanged）之前，只給 viewerTeamId 自己那一隊的名單，
 * 避免先送出的一方被對手看到。系統管理員傳入 "all"。
 */
export async function getMatchDetail(match: Match, viewer: string | "all" | null): Promise<MatchDetail> {
  const exchanged = match.lineups_exchanged_at !== null;
  type HandicapRow = Parameters<typeof describeHandicap>[0] & { team_id: string; item_id: string; game_no: number; slot: number; team_game: boolean };
  const [items, itemGames, players, results, handicaps, awards, confirmations] = await Promise.all([
    sql<{ item_id: string; name: string; slots: number }[]>`
      SELECT id AS item_id, name, slots FROM league_items WHERE league_id = ${match.league_id} ORDER BY position, id`,
    sql<{ item_id: string; game_no: number; name: string; xuefen: boolean }[]>`
      SELECT g.item_id, g.game_no, t.name, g.xuefen
      FROM league_item_games g JOIN league_items i ON i.id = g.item_id JOIN game_types t ON t.id = g.game_type_id
      WHERE i.league_id = ${match.league_id} ORDER BY g.item_id, g.game_no`,
    sql<Omit<MatchPlayer, "handicap" | "team_game">[]>`
      SELECT lp.team_id, lp.item_id, lp.slot, lp.player_id, COALESCE(player_label(p.name, p.nickname), lp.player_label) AS label
      FROM match_lineup_players lp LEFT JOIN players p ON p.id = lp.player_id
      WHERE lp.match_id = ${match.id} ORDER BY lp.item_id, lp.slot`,
    sql<{ item_id: string; game_no: number; winner_team_id: string }[]>`
      SELECT item_id, game_no, winner_team_id FROM match_games WHERE match_id = ${match.id}`,
    sql<HandicapRow[]>`
      SELECT team_id, item_id, game_no, slot, handicap_type, scoring, start_score, marks, points, steps, note, team_game
      FROM match_handicaps WHERE match_id = ${match.id}`,
    sql<MatchAward[]>`
      SELECT a.id, a.team_id, a.item_id, a.player_id, COALESCE(player_label(p.name, p.nickname), a.player_label) AS label, a.award_code, a.mark_value, a.times
      FROM match_awards a LEFT JOIN players p ON p.id = a.player_id
      WHERE a.match_id = ${match.id} ORDER BY a.id`,
    sql<{ team_id: string }[]>`SELECT team_id FROM match_confirmations WHERE match_id = ${match.id}`,
  ]);
  const visible = (teamId: string) => exchanged || viewer === "all" || teamId === viewer;
  return {
    games: items.map((item) => {
      // 舊資料沒有場次設定：當成只有一場，名稱用局名。
      const defs = itemGames.filter((g) => g.item_id === item.item_id);
      const legDefs = defs.length > 0 ? defs.map((g) => ({ game_no: g.game_no, name: gameLabel(g) })) : [{ game_no: 1, name: item.name }];
      const total = legDefs.length;
      const winners = legDefs.map((l) => results.find((r) => r.item_id === item.item_id && r.game_no === l.game_no)?.winner_team_id ?? null);
      const states = gameStates(total, winners);
      const legs = legDefs.map((l, i): MatchLeg => ({
        game_no: l.game_no,
        label: gameNoLabel(total, l.game_no),
        name: l.name,
        winner_team_id: winners[i],
        state: states[i],
        handicaps: handicaps
          .filter((h) => h.item_id === item.item_id && h.game_no === l.game_no && visible(h.team_id))
          .map((h) => ({ team_id: h.team_id, slot: h.slot, text: describeHandicap(h), team_game: h.team_game })),
      }));
      return {
        ...item,
        winner_team_id: itemWinner(total, winners),
        legs,
        players: players
          .filter((p) => p.item_id === item.item_id && visible(p.team_id))
          .map((p) => {
            const h = total === 1 ? legs[0].handicaps.find((x) => x.team_id === p.team_id && x.slot === p.slot) : undefined;
            return { ...p, handicap: h?.text ?? null, team_game: h?.team_game ?? false };
          }),
        awards: awards.filter((a) => a.item_id === item.item_id),
      };
    }),
    confirmed_teams: confirmations.map((c) => c.team_id),
  };
}

/** 某一場某隊的選手與起始分數，例如「王小明 - 461、李大華 - 501」；團體賽為「王小明、李大華 - 461」。 */
export function legPlayers(game: MatchGame, leg: MatchLeg, teamId: string): string {
  return sideText(
    game.players
      .filter((p) => p.team_id === teamId)
      .map((p) => {
        const h = leg.handicaps.find((x) => x.team_id === teamId && x.slot === p.slot);
        return { label: p.label, handicap: h?.text ?? null, team_game: h?.team_game ?? false };
      }),
  );
}

/**
 * 一局某隊的上場人員與起始分數，寫在局的上方（各場不再重複）。
 * 一局只有一場，或各場起始分數都相同時只寫一次，例如「王小明 - 451、李大華 - 701」「王小明、李大華 - 451」（團體賽）；
 * 各場不同時（例如 701＋Cricket）依場次名稱分開寫，例如「王小明、李大華 - 701：451／Cricket：8 Mark + 75 分」。
 */
export function sideSummary(game: MatchGame, teamId: string): string {
  const players = game.players.filter((p) => p.team_id === teamId);
  if (game.legs.length <= 1) return sideText(players);
  // 同名的場次（例如第 1 場與加賽都是 701）讓分相同，只取一次。
  const legs = [...new Map(game.legs.filter((l) => l.handicaps.some((h) => h.team_id === teamId)).map((l) => [l.name, l])).values()];
  if (legs.length === 0) return sideText(players);
  const textOf = (leg: MatchLeg, slot: number) => leg.handicaps.find((h) => h.team_id === teamId && h.slot === slot)?.text ?? null;
  const team = legs.every((l) => l.handicaps.filter((h) => h.team_id === teamId).every((h) => h.team_game));
  // 團體賽整隊一組，個人賽每人一組；每組列出各場的起始分數，全部相同時只寫一次。
  const units = team && players.length > 1 ? [{ label: players.map((p) => p.label).join("、"), slot: players[0].slot }] : players.map((p) => ({ label: p.label, slot: p.slot }));
  return units
    .map((u) => {
      const values = legs.map((l) => ({ name: l.name, text: textOf(l, u.slot) }));
      if (values.every((v) => v.text === null)) return u.label;
      if (values.every((v) => v.text === values[0].text)) return `${u.label} - ${values[0].text}`;
      return `${u.label} - ${values.map((v) => `${v.name}：${v.text ?? "—"}`).join("／")}`;
    })
    .join("、");
}

/** 一局各場的比分，例如「2：1」（主隊在前）；只有一場時為空字串。 */
export function legScore(match: Pick<Match, "home_team_id" | "away_team_id">, game: MatchGame): string {
  if (game.legs.length <= 1) return "";
  const count = (id: string) => game.legs.filter((l) => l.state === "done" && l.winner_team_id === id).length;
  return `${count(match.home_team_id)}：${count(match.away_team_id)}`;
}

/** 選手名稱加上起始分數，例如「王小明 - 461」「李大華 - 3 Mark + 45 分」。 */
export function playerWithHandicap(p: Pick<MatchPlayer, "label" | "handicap">): string {
  return p.handicap ? `${p.label} - ${p.handicap}` : p.label;
}

/**
 * 一隊在一局（或一場）的上場選手與起始分數。個人賽每位選手各自標示；
 * 團體賽同隊共用一個起始分數，只標示一次，例如「王小明、李大華 - 461」。
 */
export function sideText(players: Pick<MatchPlayer, "label" | "handicap" | "team_game">[]): string {
  if (players.length > 1 && players.every((p) => p.team_game && p.handicap === players[0].handicap) && players[0].handicap) {
    return `${players.map((p) => p.label).join("、")} - ${players[0].handicap}`;
  }
  return players.map(playerWithHandicap).join("、");
}

export function teamName(match: Match, teamId: string | null): string {
  return teamId === match.home_team_id ? match.home_name : teamId === match.away_team_id ? match.away_name : "—";
}

export function isParticipant(match: Pick<Match, "home_team_id" | "away_team_id">, teamId: string | null | undefined): boolean {
  return teamId === match.home_team_id || teamId === match.away_team_id;
}

/** 一筆 Award 最多可填的次數。 */
export const AWARD_TIMES_MAX = 10;

/** 範例：HAT、MARK 7（不含次數） */
export function awardLabel(award: Pick<MatchAward, "award_code" | "mark_value">): string {
  return award.mark_value === null ? award.award_code : `${award.award_code} ${award.mark_value}`;
}

/** 一局中某隊每個人的 Award，相同項目合併計數。範例：{ label: "王小明", awards: "HAT ×2、MARK 7" } */
export function summarizeAwards(awards: MatchAward[], teamId: string): { label: string; awards: string }[] {
  const people = new Map<string, Map<string, number>>();
  for (const award of awards.filter((a) => a.team_id === teamId)) {
    const counts = people.get(award.label) ?? new Map<string, number>();
    counts.set(awardLabel(award), (counts.get(awardLabel(award)) ?? 0) + award.times);
    people.set(award.label, counts);
  }
  return [...people].map(([label, counts]) => ({
    label,
    awards: [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join("、"),
  }));
}

export type AwardType = { code: string; needs_value: boolean; has_count: boolean };
export function listAwardTypes() {
  return sql<AwardType[]>`SELECT code, needs_value, has_count FROM award_types ORDER BY position`;
}

export function formatLabel(format: keyof typeof SCHEDULERS | null): string {
  return format ? SCHEDULERS[format].label : "—";
}

// ---- 各隊場次（race_events）對應的對戰資訊 -----------------------------------------

export type EventMatch = {
  match_id: string | null;
  sid: string | null;
  opponent: string | null;
  is_home: boolean | null;
  venue_name: string | null;
  venue_address: string | null;
};

/** 查詢別名 e 為 race_events 時使用，和 eventMatchJoins 一起用。 */
export const eventMatchColumns = () => sql`
  m.id AS match_id, m.sid, CASE WHEN m.home_team_id = e.team_id THEN aw.name ELSE hm.name END AS opponent,
  (m.home_team_id = e.team_id) AS is_home, hm.venue_name, hm.venue_address`;

export const eventMatchJoins = () => sql`
  LEFT JOIN league_matches m ON m.id = e.match_id
  LEFT JOIN teams hm ON hm.id = m.home_team_id
  LEFT JOIN teams aw ON aw.id = m.away_team_id`;

/** 範例：主場 vs 台中鏢客。沒有對戰（V3 的舊場次）回傳空字串。 */
export function versus(match: Pick<EventMatch, "opponent" | "is_home">): string {
  return match.opponent ? `${match.is_home ? "主場" : "客場"} vs ${match.opponent}` : "";
}

export function venueText(match: { venue_name: string | null; venue_address: string | null }): string {
  return [match.venue_name, match.venue_address].filter(Boolean).join("・") || "主隊尚未填寫";
}
