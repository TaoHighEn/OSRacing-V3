import { after } from "next/server";
import { ensureSystemRichMenu, ensureTeamRichMenu } from "@/lib/richmenu";
import { isSystemChannel } from "@/lib/system";
import { handleSystemWebhook, handleWebhook } from "@/lib/webhook";

export const dynamic = "force-dynamic";

/** /api/line/webhook/<隊伍 ID>，以及系統官方帳號 /api/line/webhook/register、/api/line/webhook/admin。 */
export async function POST(request: Request, { params }: { params: Promise<{ team: string }> }) {
  const { team } = await params;
  if (isSystemChannel(team)) {
    const res = await handleSystemWebhook(request, team);
    // 回覆後順便確認圖文選單是最新的（Token 換了或選單改版時自動重新套用）。
    if (res.ok) after(() => ensureSystemRichMenu().then(() => undefined));
    return res;
  }
  if (!/^\d+$/.test(team)) return new Response("unknown team", { status: 404 });
  const res = await handleWebhook(request, team);
  if (res.ok) after(() => ensureTeamRichMenu(team).then(() => undefined));
  return res;
}
