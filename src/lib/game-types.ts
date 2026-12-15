import { sql } from "./db";
import type { HandicapType, Scoring } from "./handicap/calc";
import { itemAutoName } from "./item-games";

/**
 * 比賽項目清單（系統管理員維護）。聯賽的比賽項目從這裡選，讓分依項目的類型計算：
 * PPD 類（501、701、1101、Count Up）、MPR 類（Cricket、Cricket Count Up、Half It）、不讓分（Fun Game）。
 * 已被聯賽使用的項目不能刪除，只能停用（停用後新增聯賽項目時不會出現在選單）。
 */

export type GameType = {
  id: string;
  name: string;
  handicap_type: HandicapType | "none";
  scoring: Scoring;
  base_score: number;
  /** 扣分賽讓分後的最低起始分數，null 表示不限。 */
  min_score: number | null;
  /** PPD 讓分上限，null 表示不限。 */
  max_points: number | null;
  position: number;
  active: boolean;
  used: number;
};

export const HANDICAP_TYPE_LABEL: Record<GameType["handicap_type"], string> = { ppd: "PPD", mpr: "MPR", none: "不讓分" };
export const SCORING_LABEL: Record<Scoring, string> = {
  countdown: "扣分賽",
  countup: "加分賽",
  marks: "Mark 讓分",
};

export function listGameTypes(onlyActive = false): Promise<GameType[]> {
  return sql<GameType[]>`
    SELECT g.id, g.name, g.handicap_type, g.scoring, g.base_score, g.min_score, g.max_points, g.position, g.active,
      (SELECT count(*)::int FROM league_items i
       WHERE i.game_type_id = g.id OR EXISTS (SELECT 1 FROM league_item_games x WHERE x.item_id = i.id AND x.game_type_id = g.id)) AS used
    FROM game_types g
    WHERE ${onlyActive ? sql`g.active` : sql`TRUE`}
    ORDER BY g.position, g.id`;
}

export type GameTypeInput = { name: string; handicap_type: GameType["handicap_type"]; scoring: Scoring; base_score: number; min_score: number | null; max_points: number | null };

export function parseGameType(formData: FormData): GameTypeInput | { error: string } {
  const get = (key: string) => String(formData.get(key) ?? "").trim();
  const name = get("name");
  const handicap_type = get("handicap_type") as GameTypeInput["handicap_type"];
  const scoring = get("scoring") as Scoring;
  const base_score = Number(get("base_score") || "0");
  if (!name) return { error: "請輸入項目名稱" };
  if (name.length > 30) return { error: "項目名稱最多 30 字" };
  if (!(handicap_type in HANDICAP_TYPE_LABEL)) return { error: "請選擇讓分類型" };
  if (!(scoring in SCORING_LABEL)) return { error: "請選擇計分方式" };
  if (!Number.isInteger(base_score) || base_score < 0 || base_score > 100000) return { error: "起始分數需為 0～100000 的整數" };
  const minRaw = get("min_score");
  const min_score = minRaw === "" ? null : Number(minRaw);
  if (min_score != null && (!Number.isInteger(min_score) || min_score < 0 || min_score > base_score)) return { error: "最低起始分數需為 0 到起始分數之間的整數，或留空" };
  const maxRaw = get("max_points");
  const max_points = maxRaw === "" ? null : Number(maxRaw);
  if (max_points != null && (!Number.isInteger(max_points) || max_points < 0 || max_points > 100000)) return { error: "讓分上限需為 0 以上的整數，或留空" };
  return { name, handicap_type, scoring, base_score, min_score, max_points };
}

function duplicate(err: unknown): boolean {
  return (err as { code?: string })?.code === "23505";
}

export async function createGameType(input: GameTypeInput): Promise<string | null> {
  try {
    await sql`
      INSERT INTO game_types (name, handicap_type, scoring, base_score, min_score, max_points, position)
      VALUES (${input.name}, ${input.handicap_type}, ${input.scoring}, ${input.base_score}, ${input.min_score}, ${input.max_points},
              (SELECT COALESCE(max(position), 0) + 1 FROM game_types))`;
    return null;
  } catch (err) {
    if (duplicate(err)) return `已經有「${input.name}」這個項目`;
    throw err;
  }
}

/** 改名會同步更新各聯賽中使用這個項目的局名（局名由場次名稱組成）。 */
export async function updateGameType(id: string, input: GameTypeInput): Promise<string | null> {
  if (!/^\d+$/.test(id)) return "找不到項目";
  try {
    return await sql.begin(async (tx) => {
      const [old] = await tx<{ name: string }[]>`SELECT name FROM game_types WHERE id = ${id} FOR UPDATE`;
      if (!old) return "找不到項目";
      const rows = await tx`
        UPDATE game_types SET name = ${input.name}, handicap_type = ${input.handicap_type}, scoring = ${input.scoring}, base_score = ${input.base_score}, min_score = ${input.min_score}, max_points = ${input.max_points}
        WHERE id = ${id} RETURNING id`;
      if (rows.length === 0) return "找不到項目";
      if (old.name !== input.name) {
        const items = await tx<{ id: string; name: string; games: { id: string; name: string; xuefen: boolean }[] }[]>`
          SELECT i.id, i.name,
            json_agg(json_build_object('id', g.game_type_id::text, 'name', t.name, 'xuefen', g.xuefen) ORDER BY g.game_no) AS games
          FROM league_items i JOIN league_item_games g ON g.item_id = i.id JOIN game_types t ON t.id = g.game_type_id
          WHERE i.id IN (SELECT item_id FROM league_item_games WHERE game_type_id = ${id})
          GROUP BY i.id`;
        for (const item of items) {
          const before = itemAutoName(item.games.map((g) => (g.id === id ? { ...g, name: old.name } : g)));
          const after = itemAutoName(item.games);
          if (item.name === before && before !== after) await tx`UPDATE league_items SET name = ${after} WHERE id = ${item.id}`;
        }
      }
      return null;
    });
  } catch (err) {
    if (duplicate(err)) return `已經有「${input.name}」這個項目`;
    throw err;
  }
}

export async function setGameTypeActive(id: string, active: boolean): Promise<void> {
  if (!/^\d+$/.test(id)) return;
  await sql`UPDATE game_types SET active = ${active} WHERE id = ${id}`;
}

export async function moveGameType(id: string, direction: -1 | 1): Promise<void> {
  const list = await listGameTypes();
  const i = list.findIndex((g) => g.id === id);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  await sql.begin(async (tx) => {
    for (const [index, g] of list.entries()) await tx`UPDATE game_types SET position = ${index + 1} WHERE id = ${g.id}`;
  });
}

/** 只能刪除沒有被任何聯賽使用的項目。 */
export async function deleteGameType(id: string): Promise<string | null> {
  if (!/^\d+$/.test(id)) return "找不到項目";
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM league_items i
    WHERE i.game_type_id = ${id} OR EXISTS (SELECT 1 FROM league_item_games x WHERE x.item_id = i.id AND x.game_type_id = ${id})`;
  if (n > 0) return `有 ${n} 個聯賽項目使用中，不能刪除，可以改為停用`;
  await sql`DELETE FROM game_types WHERE id = ${id}`;
  return null;
}
