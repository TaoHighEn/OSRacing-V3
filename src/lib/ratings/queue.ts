// 隊員等級更新的背景工作入口。其他功能只呼叫這裡的函式，不直接查詢外部網站：
//   隊員加入（入隊核准、後台新增、改名）→ queuePlayerRatings([playerId])
//   開賽前、完賽後                      → queueLeagueRatings(leagueId)
// 排入佇列失敗只記錄，不影響原本的操作。

import { send as queueSend } from "@vercel/queue";
import { isDryRun } from "../line";
import { leaguePlayerIds, refreshPlayerRatings } from "./refresh";

export const RATINGS_TOPIC = "player-ratings";
export type RatingsMessage = { playerIds: string[]; reason: string };

/** 一則訊息最多處理幾位；多則訊息錯開時間，避免同時大量查詢對方網站。 */
const CHUNK = 15;
const STAGGER_SECONDS = 90;

function disabled(): boolean {
  return process.env.PLAYER_RATINGS === "off";
}

export async function queuePlayerRatings(playerIds: string[], reason: string): Promise<void> {
  const ids = [...new Set(playerIds.map(String))].filter((id) => /^\d+$/.test(id));
  if (ids.length === 0 || disabled()) return;

  // 本機模擬沒有佇列：直接在背景執行，不等待結果。
  if (isDryRun()) {
    void refreshPlayerRatings(ids)
      .then((s) => console.log(`[ratings] ${reason}：查詢 ${s.checked} 位，查到 ${s.found}，查不到 ${s.missing}，失敗 ${s.errors}`))
      .catch((err) => console.error("[ratings] 本機更新失敗：", err));
    return;
  }

  for (let i = 0; i * CHUNK < ids.length; i++) {
    const chunk = ids.slice(i * CHUNK, (i + 1) * CHUNK);
    try {
      await queueSend(RATINGS_TOPIC, { playerIds: chunk, reason } satisfies RatingsMessage, { delaySeconds: i * STAGGER_SECONDS });
    } catch (err) {
      console.error(`[ratings] 無法排入等級更新（${reason}）：`, err);
    }
  }
}

export async function queueLeagueRatings(leagueId: string, reason: string): Promise<void> {
  if (disabled()) return;
  try {
    await queuePlayerRatings(await leaguePlayerIds(leagueId), reason);
  } catch (err) {
    console.error(`[ratings] 無法排入聯賽 ${leagueId} 的等級更新：`, err);
  }
}
