// 讓分的資料庫存取：聯賽讓分設定、等級表，以及在排賽交換時寫入每位上場選手的讓分（match_handicaps）。

import type { TransactionSql } from "postgres";
import { sql } from "../db";
import { computeGame, parseRating, type HandicapSettings, type HandicapType, type RatingLevel, type Scoring } from "./calc";

type Db = typeof sql | TransactionSql;

/** teamItems：勾選為團體賽的比賽項目（league_items.id）。 */
export type LeagueHandicap = HandicapSettings & { enabled: boolean; teamItems?: string[] };

type SettingsRow = {
  hc_enabled: boolean;
  hc_ppd_step: string;
  hc_ppd_points: string;
  hc_mpr_step: string;
  hc_mpr_marks: number;
  hc_mark_max: number;
  hc_mark_points: number;
};

function fromRow(r: SettingsRow): LeagueHandicap {
  return {
    enabled: r.hc_enabled,
    ppdStep: Number(r.hc_ppd_step),
    ppdPoints: Number(r.hc_ppd_points),
    mprStep: Number(r.hc_mpr_step),
    mprMarks: r.hc_mpr_marks,
    markMax: r.hc_mark_max,
    markPoints: r.hc_mark_points,
  };
}

async function readSettings(db: Db, leagueId: string): Promise<LeagueHandicap | null> {
  const [row] = await db<SettingsRow[]>`
    SELECT hc_enabled, hc_ppd_step, hc_ppd_points, hc_mpr_step, hc_mpr_marks, hc_mark_max, hc_mark_points
    FROM leagues WHERE id = ${leagueId}`;
  return row ? fromRow(row) : null;
}

export function getLeagueHandicap(leagueId: string): Promise<LeagueHandicap | null> {
  if (!/^\d+$/.test(leagueId)) return Promise.resolve(null);
  return readSettings(sql, leagueId);
}

export async function listRatingLevels(db: Db = sql): Promise<RatingLevel[]> {
  const rows = await db<{ level: number; ppd_min: string; ppd_max: string | null; mpr_min: string; mpr_max: string | null }[]>`
    SELECT level, ppd_min, ppd_max, mpr_min, mpr_max FROM rating_levels ORDER BY level DESC`;
  return rows.map((r) => ({
    level: r.level,
    ppd_min: Number(r.ppd_min),
    ppd_max: r.ppd_max == null ? null : Number(r.ppd_max),
    mpr_min: Number(r.mpr_min),
    mpr_max: r.mpr_max == null ? null : Number(r.mpr_max),
  }));
}

export function parseHandicapSettings(formData: FormData): LeagueHandicap | { error: string } {
  const num = (key: string) => Number(String(formData.get(key) ?? "").trim());
  const settings: LeagueHandicap = {
    enabled: formData.get("hc_enabled") === "on",
    ppdStep: num("hc_ppd_step"),
    ppdPoints: num("hc_ppd_points"),
    mprStep: num("hc_mpr_step"),
    mprMarks: num("hc_mpr_marks"),
    markMax: num("hc_mark_max"),
    markPoints: num("hc_mark_points"),
    teamItems: formData.getAll("team_item").map(String).filter((id) => /^\d+$/.test(id)),
  };
  const step = (n: number) => Number.isFinite(n) && n > 0 && n <= 100 && Math.round(n * 1000) === n * 1000;
  const count = (n: number, min = 0) => Number.isInteger(n) && n >= min && n <= 10000;
  const points = (n: number) => Number.isFinite(n) && n >= 0 && n <= 10000 && Math.round(n * 100) === n * 100;
  if (!step(settings.ppdStep) || !step(settings.mprStep)) return { error: "級距需大於 0，最多 3 位小數" };
  if (!points(settings.ppdPoints)) return { error: "PPD 讓分需為 0 以上，最多 2 位小數" };
  if (!count(settings.mprMarks) || !count(settings.markPoints)) return { error: "Mark 數與加分需為 0 以上的整數" };
  if (!count(settings.markMax)) return { error: "最多讓幾個 Mark 需為 0 以上的整數" };
  return settings;
}

/** 儲存讓分設定（含團體賽的項目），並重新計算這個聯賽中已交換排賽、還在比賽中的場次。回傳重算的場數。 */
export async function saveLeagueHandicap(leagueId: string, s: LeagueHandicap): Promise<number> {
  return sql.begin(async (tx) => {
    await tx`
      UPDATE leagues SET hc_enabled = ${s.enabled}, hc_ppd_step = ${s.ppdStep}, hc_ppd_points = ${s.ppdPoints},
        hc_mpr_step = ${s.mprStep}, hc_mpr_marks = ${s.mprMarks}, hc_mark_max = ${s.markMax}, hc_mark_points = ${s.markPoints}
      WHERE id = ${leagueId}`;
    if (s.teamItems) {
      await tx`UPDATE league_items SET team_game = (id = ANY(${s.teamItems}::bigint[])) WHERE league_id = ${leagueId}`;
    }
    const matches = await tx<{ id: string }[]>`
      SELECT m.id FROM league_matches m JOIN league_rounds d ON d.id = m.round_id
      WHERE d.league_id = ${leagueId} AND m.status = 'ready' FOR UPDATE OF m`;
    for (const m of matches) await writeMatchHandicaps(tx, m.id);
    return matches.length;
  });
}

type LineupRow = {
  item_id: string;
  game_no: number;
  team_id: string;
  slot: number;
  player_id: string | null;
  level: string | null;
  handicap_type: HandicapType | "none" | null;
  scoring: Scoring | null;
  base_score: number | null;
  min_score: number | null;
  max_points: number | null;
  team_game: boolean;
};

/**
 * 依目前的等級與聯賽讓分設定，重寫這場所有選手每一局、每一場的讓分。在排賽交換的交易中呼叫。
 * 聯賽沒開讓分、或項目不讓分（沒對應比賽項目清單、或類型為不讓分）時不寫入。
 */
export async function writeMatchHandicaps(tx: TransactionSql, matchId: string): Promise<void> {
  await tx`DELETE FROM match_handicaps WHERE match_id = ${matchId}`;
  const [league] = await tx<{ league_id: string }[]>`
    SELECT d.league_id FROM league_matches m JOIN league_rounds d ON d.id = m.round_id WHERE m.id = ${matchId}`;
  if (!league) return;
  const settings = await readSettings(tx, league.league_id);
  if (!settings?.enabled) return;

  const rows = await tx<LineupRow[]>`
    SELECT lp.item_id, COALESCE(ig.game_no, 1) AS game_no, lp.team_id, lp.slot, lp.player_id, p.level,
      g.handicap_type, g.scoring, g.base_score, g.min_score, g.max_points, i.team_game
    FROM match_lineup_players lp
    JOIN league_items i ON i.id = lp.item_id
    LEFT JOIN league_item_games ig ON ig.item_id = i.id
    LEFT JOIN game_types g ON g.id = COALESCE(ig.game_type_id, i.game_type_id)
    LEFT JOIN players p ON p.id = lp.player_id
    WHERE lp.match_id = ${matchId}
    ORDER BY lp.item_id, game_no, lp.team_id, lp.slot`;
  const levels = await listRatingLevels(tx);

  const byItem = new Map<string, LineupRow[]>();
  for (const r of rows) byItem.set(`${r.item_id}:${r.game_no}`, [...(byItem.get(`${r.item_id}:${r.game_no}`) ?? []), r]);

  const out: Record<string, unknown>[] = [];
  for (const players of byItem.values()) {
    const { handicap_type: type, scoring, base_score, min_score, max_points, team_game } = players[0];
    if (!type || type === "none" || !scoring) continue;
    const key = (r: LineupRow) => `${r.team_id}:${r.slot}`;
    const result = computeGame(
      { handicapType: type, scoring, baseScore: base_score ?? 0, minScore: min_score, maxPoints: max_points, teamGame: team_game },
      players.map((r) => ({ key: key(r), rating: parseRating(r.level), team: r.team_id })),
      levels,
      settings,
    );
    for (const r of players) {
      const h = result.find((x) => x.key === key(r))!;
      out.push({
        match_id: matchId, team_id: r.team_id, item_id: r.item_id, game_no: r.game_no, slot: r.slot, player_id: r.player_id,
        handicap_type: type, scoring, rating: h.rating, standard: h.standard, steps: h.steps,
        start_score: h.startScore, marks: h.marks, points: h.points, note: h.note, team_game,
      });
    }
  }
  if (out.length > 0) await tx`INSERT INTO match_handicaps ${tx(out)}`;
}

export type StoredHandicap = {
  team_id: string;
  item_id: string;
  game_no: number;
  slot: number;
  handicap_type: HandicapType;
  scoring: Scoring;
  start_score: number | null;
  marks: number | null;
  points: number | null;
  steps: number | null;
  note: string;
  team_game: boolean;
};

export function listMatchHandicaps(matchId: string): Promise<StoredHandicap[]> {
  return sql<StoredHandicap[]>`
    SELECT team_id, item_id, game_no, slot, handicap_type, scoring, start_score, marks, points, steps, note, team_game
    FROM match_handicaps WHERE match_id = ${matchId}`;
}
