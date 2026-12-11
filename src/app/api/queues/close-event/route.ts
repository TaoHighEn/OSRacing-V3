import { handleCallback } from "@vercel/queue";
import { handleCloseMessage } from "@/lib/close";

export const POST = handleCallback(
  async (message: { eventId: string }) => {
    await handleCloseMessage(message.eventId);
  },
  {
    // LINE 暫時失敗時重試幾次；仍失敗就放棄，錯誤已記錄在場次上，後台可手動重傳。
    retry: (_error, metadata) =>
      metadata.deliveryCount > 5 ? { acknowledge: true } : { afterSeconds: 60 },
  },
);
