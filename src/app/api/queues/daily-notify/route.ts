import { handleCallback } from "@vercel/queue";
import { forwardWakeToProduction } from "@/lib/clock";

export const POST = handleCallback(
  async () => {
    await forwardWakeToProduction();
  },
  {
    // 每 5 分鐘重試，最多約 2.5 小時，撐過暫時性故障；重試只會補發失敗的場次，不會重複發送。
    retry: (_error, metadata) =>
      metadata.deliveryCount > 30 ? { acknowledge: true } : { afterSeconds: 300 },
  },
);
