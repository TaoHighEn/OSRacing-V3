import { handleCallback } from "@vercel/queue";
import type { RatingsMessage } from "@/lib/ratings/queue";
import { refreshPlayerRatings } from "@/lib/ratings/refresh";

// 查詢外部網站較慢（每位約 1～3 秒），一則訊息最多 15 位。
export const maxDuration = 300;

export const POST = handleCallback(
  async (message: RatingsMessage) => {
    const s = await refreshPlayerRatings(message.playerIds ?? []);
    console.log(`[ratings] ${message.reason}：查詢 ${s.checked} 位，查到 ${s.found}，查不到 ${s.missing}，失敗 ${s.errors}`);
    // 有人因連線失敗沒查到就整則重試；已查到的再查一次只會得到相同結果，隊長通知也不會重複。
    if (s.errors > 0) throw new Error(`${s.errors} 位查詢失敗`);
  },
  {
    // 每 10 分鐘重試，最多 6 次。
    retry: (_error, metadata) => (metadata.deliveryCount > 6 ? { acknowledge: true } : { afterSeconds: 600 }),
  },
);
