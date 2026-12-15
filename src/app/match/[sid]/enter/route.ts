import { redirect } from "next/navigation";
import { rememberMatchTeam, verifyMatchLink } from "@/lib/match-access";
import { getMatchBySid, isParticipant } from "@/lib/matches";
import { getTeam } from "@/lib/teams";

/** 隊長從 LINE 點進來的專屬連結：驗證簽章、記住代表哪一隊，再轉到兩隊共用的當日賽事頁。 */
export async function GET(request: Request, { params }: { params: Promise<{ sid: string }> }) {
  const { sid } = await params;
  const query = new URL(request.url).searchParams;
  const teamId = query.get("t") ?? "";
  const match = await getMatchBySid(sid);
  if (!match) return new Response("找不到賽事", { status: 404 });
  if (!isParticipant(match, teamId) || !verifyMatchLink(sid, teamId, query.get("k") ?? "")) {
    return new Response("連結無效，請從隊伍主控台或最新的 LINE 通知開啟", { status: 403 });
  }
  if ((await getTeam(teamId))?.disabled_at) return new Response("隊伍已停用，請洽系統管理員", { status: 403 });
  await rememberMatchTeam(sid, teamId);
  redirect(`/match/${sid}`);
}
