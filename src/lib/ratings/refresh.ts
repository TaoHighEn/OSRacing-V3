// 更新隊員等級：查詢兩個網站 → 依規則判斷 → 寫回 players.level；查不到的通知隊長自己填。
// 只由背景工作（佇列）呼叫，不在使用者操作的流程裡等待。

import { sql } from "../db";
import { pushToOfficers } from "../officers";
import { appUrl } from "../urls";
import { searchPdarts, type PdartsSession } from "./pdarts";
import { searchPhoenix } from "./phoenix";
import { formatRating, resolveRating, SOURCE_LABEL, type Resolution } from "./resolve";

/** 兩次查詢之間的間隔，避免短時間大量查詢對方網站。 */
const PAUSE_MS = 800;

export type Lookup = Resolution | { status: "error"; note: string };

/** 查一位玩家（以真實姓名）。不碰資料庫。 */
export async function lookupRating(name: string, session: PdartsSession = {}): Promise<Lookup> {
  let phoenix;
  try {
    phoenix = await searchPhoenix(name);
  } catch (err) {
    return { status: "error", note: `鳳凰國際站查詢失敗：${message(err)}` };
  }
  // 鳳凰已經有唯一答案就不必查 pdarts。
  const quick = resolveRating(phoenix, []);
  if (quick.status === "found" && quick.source === "phoenix") return quick;

  // pdarts 連不上時會先自動重新取得金鑰再試；仍失敗就當作沒有 pdarts，照鳳凰的結果判斷。
  let pdarts;
  try {
    pdarts = await searchPdarts(name, session);
  } catch (err) {
    console.error("[ratings] pdarts 查詢發生例外：", err);
    pdarts = null;
  }
  const result = resolveRating(phoenix, pdarts ?? []);
  if (pdarts === null && result.status !== "found") return { ...result, note: `${result.note.replace("與 pdarts 都", "")}（pdarts 暫時無法使用，沒有查詢）` };
  return result;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

type PlayerRow = { id: string; team_id: string; name: string; level: string; notified_name: string | null };

export type RefreshSummary = { checked: number; found: number; missing: number; errors: number; notified: string[] };

/**
 * 更新指定隊員的等級。查到就寫入（覆蓋手動填的值）；查不到時保留原本的等級，
 * 若還沒有等級，通知該隊隊長、副隊長自行填寫（同一位、同一個姓名只通知一次）。
 */
export async function refreshPlayerRatings(playerIds: string[]): Promise<RefreshSummary> {
  const summary: RefreshSummary = { checked: 0, found: 0, missing: 0, errors: 0, notified: [] };
  const ids = playerIds.filter((id) => /^\d+$/.test(id));
  if (ids.length === 0) return summary;

  const players = await sql<PlayerRow[]>`
    SELECT p.id, p.team_id, p.name, p.level,
      CASE WHEN r.captain_notified_at IS NOT NULL THEN r.looked_up_name END AS notified_name
    FROM players p
    JOIN teams t ON t.id = p.team_id AND t.disabled_at IS NULL
    LEFT JOIN player_ratings r ON r.player_id = p.id
    WHERE p.id = ANY(${ids}::bigint[])
    ORDER BY p.id`;

  const session: PdartsSession = {};
  const toNotify = new Map<string, { player: PlayerRow; note: string }[]>();

  for (const [i, player] of players.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, PAUSE_MS));
    const result = await lookupRating(player.name, session);
    summary.checked++;
    if (result.status === "error") {
      summary.errors++;
      console.error(`[ratings] 隊員 ${player.id} 查詢失敗：${result.note}`);
      continue;
    }

    const isFound = result.status === "found";
    await sql`
      INSERT INTO player_ratings (player_id, status, source, rating, external_id, note, looked_up_name, checked_at)
      VALUES (${player.id}, ${result.status}, ${isFound ? result.source : null}, ${isFound ? result.rating : null},
              ${isFound ? result.id : ""}, ${result.note}, ${player.name}, now())
      ON CONFLICT (player_id) DO UPDATE SET
        status = EXCLUDED.status, source = EXCLUDED.source, rating = EXCLUDED.rating, external_id = EXCLUDED.external_id,
        note = EXCLUDED.note, looked_up_name = EXCLUDED.looked_up_name, checked_at = EXCLUDED.checked_at,
        captain_notified_at = CASE WHEN player_ratings.looked_up_name = EXCLUDED.looked_up_name AND EXCLUDED.status <> 'found'
                                   THEN player_ratings.captain_notified_at END`;

    if (isFound) {
      summary.found++;
      const level = formatRating(result.rating);
      await sql`
        UPDATE players SET level = ${level}, level_source = ${result.source}, level_updated_at = now()
        WHERE id = ${player.id} AND (level <> ${level} OR level_source <> ${result.source})`;
      continue;
    }

    summary.missing++;
    if (player.level === "" && player.notified_name !== player.name) {
      const list = toNotify.get(player.team_id) ?? [];
      list.push({ player, note: result.note });
      toNotify.set(player.team_id, list);
    }
  }

  for (const [teamId, list] of toNotify) {
    const lines = list.map(({ player, note }) => `・${player.name}（${note}）`);
    const text = [
      "以下隊員查不到等級，請到隊伍管理後台的「成員」填入隊員卡片等級：",
      ...lines,
      "",
      `${appUrl()}/admin/players`,
    ].join("\n");
    const push = await pushToOfficers(teamId, [{ type: "text", text }]);
    if (push.sent.length > 0) {
      const notifiedIds = list.map(({ player }) => player.id);
      await sql`UPDATE player_ratings SET captain_notified_at = now() WHERE player_id = ANY(${notifiedIds}::bigint[])`;
      summary.notified.push(...list.map(({ player }) => player.name));
    } else {
      console.error(`[ratings] 隊伍 ${teamId} 無法通知隊長填寫等級：${push.failed.join("、")}`);
    }
  }
  return summary;
}

/** 聯賽中所有參賽隊伍（未停用）的隊員。 */
export async function leaguePlayerIds(leagueId: string): Promise<string[]> {
  if (!/^\d+$/.test(leagueId)) return [];
  const rows = await sql<{ id: string }[]>`
    SELECT DISTINCT rp.player_id AS id
    FROM races r
    JOIN teams t ON t.id = r.team_id AND t.disabled_at IS NULL
    JOIN race_players rp ON rp.race_id = r.id
    WHERE r.league_id = ${leagueId} AND r.active
    ORDER BY 1`;
  return rows.map((r) => String(r.id));
}

export function describeSource(source: string): string {
  return source in SOURCE_LABEL ? SOURCE_LABEL[source as keyof typeof SOURCE_LABEL] : "手動輸入";
}
