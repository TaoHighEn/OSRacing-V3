import type { ApplicationDecision } from "./accounts";
import * as R from "./bot/register-messages";
import { fetchBotInfo, isDryRun, pushMessages } from "./line";
import { getSystemChannel } from "./system";
import { getLineChannel } from "./teams";

/** 主隊官方帳號的 LINE ID（@xxxx），用來產生加好友連結。尚未設定或查不到時回傳 null。 */
export async function teamBasicId(teamId: string): Promise<string | null> {
  if (isDryRun()) return `@team${teamId}`;
  try {
    const channel = await getLineChannel(teamId);
    if (!channel.token) return null;
    return (await fetchBotInfo(channel)).basicId;
  } catch {
    return null;
  }
}

/**
 * 入隊核准後，由系統官方帳號（飛鏢聯賽管理員）推播主隊官方帳號的加好友按鈕。
 * 回傳給隊伍管理員看的說明。
 */
export async function sendTeamInvite(teamId: string, teamName: string, decision: ApplicationDecision): Promise<string> {
  if (!decision.approved) return "";
  if (!decision.accountFollowed) return "對方已封鎖飛鏢聯賽管理員，無法通知，請直接把本隊官方帳號分享給他";
  try {
    const channel = await getSystemChannel("register");
    if (!channel.token && !isDryRun()) return "系統官方帳號尚未設定，無法通知";
    const basicId = await teamBasicId(teamId);
    await pushMessages(channel, decision.accountLineUserId, [R.approvedInvite(teamName, basicId, decision.bound)]);
    return decision.bound ? "已由飛鏢聯賽管理員通知對方" : "已由飛鏢聯賽管理員傳送本隊官方帳號給對方";
  } catch (err) {
    return `通知失敗（${err instanceof Error ? err.message : String(err)}）`;
  }
}
