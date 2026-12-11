import { firstTeamId, handleWebhook } from "@/lib/webhook";

export const dynamic = "force-dynamic";

/** 舊版網址（沒有隊伍 ID）：導向第一個隊伍，讓已設定的 LINE Webhook 不會中斷。 */
export async function POST(request: Request) {
  const teamId = await firstTeamId();
  if (!teamId) return new Response("unknown team", { status: 404 });
  return handleWebhook(request, teamId);
}
