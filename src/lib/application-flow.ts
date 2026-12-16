import { countPendingApplications, decideApplication, getApplicationInfo, type Application, type ApplicationDecision } from "./accounts";
import * as R from "./bot/register-messages";
import { applicationRequest } from "./bot/match-messages";
import { playerLabel, sql } from "./db";
import { sendTeamInvite } from "./invite";
import { isDryRun, multicast, pushMessages, type LineMessage } from "./line";
import { listOfficers, pushToOfficers, ROLE_LABEL, type OfficerPush } from "./officers";
import { getSystemChannel } from "./system";

// 入隊申請的通知流程，主控台與隊長的 LINE 按鈕走同一套：
// 1. 玩家在系統官方帳號送出申請 → 本隊官方帳號推播給隊長、副隊長、機器人擁有人確認，同時通知系統管理員。
// 2. 收到通知的人（或主控台）決定 → 結果回到系統，由系統官方帳號通知申請人與系統管理員。

/** 通知所有系統管理員（系統官方帳號推播，計入系統官方帳號的額度）。失敗不影響主流程。 */
async function notifyAdmins(message: LineMessage): Promise<void> {
  try {
    const channel = await getSystemChannel("register");
    if (!channel.token && !isDryRun()) return;
    const admins = await sql<{ line_user_id: string }[]>`SELECT line_user_id FROM system_admins WHERE line_followed`;
    if (admins.length > 0) await multicast(channel, admins.map((a) => a.line_user_id), [message]);
  } catch (err) {
    console.error("[applications] 通知系統管理員失敗：", err);
  }
}

export async function announceApplication(application: Application, applicant: { name: string; nickname: string; line_display_name: string }): Promise<OfficerPush> {
  const push = await pushToOfficers(application.team_id, [applicationRequest(application, applicant)], { withOwner: true });
  if (push.sentTo?.length) {
    await sql`UPDATE team_applications SET notified_line_user_ids = ${push.sentTo} WHERE id = ${application.id}`;
  }
  const pending = await countPendingApplications(application.team_id);
  await notifyAdmins(R.adminNewApplication(playerLabel(applicant), application.team_name, pending, push));
  return push;
}

/**
 * 可以在 LINE 上審核這筆入隊申請的人：收到這筆申請通知的人，以及目前的隊長、副隊長、機器人擁有人。
 * 回傳顯示用的身分（例如「隊長 王小明」），沒有權限時回傳 null。
 */
export async function findApplicationReviewer(teamId: string, applicationId: string, lineUserId: string): Promise<string | null> {
  const officer = (await listOfficers(teamId, { withOwner: true })).find((o) => o.line_user_id === lineUserId);
  if (officer) return `${ROLE_LABEL[officer.role]} ${officer.label}`;
  if (!/^\d+$/.test(applicationId)) return null;
  const [row] = await sql<{ name: string | null; nickname: string | null }[]>`
    SELECT p.name, p.nickname
    FROM team_applications a LEFT JOIN players p ON p.team_id = a.team_id AND p.line_user_id = ${lineUserId}
    WHERE a.id = ${applicationId} AND a.team_id = ${teamId} AND ${lineUserId} = ANY(a.notified_line_user_ids)`;
  if (!row) return null;
  return row.name ? `收到通知的 ${playerLabel({ name: row.name, nickname: row.nickname ?? "" })}` : "收到通知的成員";
}

export type DecideOutcome =
  | { kind: "decided"; decision: ApplicationDecision; note: string }
  | { kind: "already"; name: string; status: Application["status"]; decidedBy: string }
  | { kind: "not_found" };

/** by：決定的人，例如「隊長 王小明」或「主控台」。 */
export async function decideAndNotify(team: { id: string; name: string }, applicationId: string, approve: boolean, by: string): Promise<DecideOutcome> {
  const decision = await decideApplication(team.id, applicationId, approve, by);
  if (!decision) {
    const info = await getApplicationInfo(team.id, applicationId);
    return info ? { kind: "already", name: playerLabel(info), status: info.status, decidedBy: info.decided_by } : { kind: "not_found" };
  }
  const note = approve ? await sendTeamInvite(team.id, team.name, decision) : await sendRejection(team.name, decision);
  await notifyAdmins(R.adminDecision(decision.name, team.name, approve, by));
  return { kind: "decided", decision, note };
}

async function sendRejection(teamName: string, decision: ApplicationDecision): Promise<string> {
  if (!decision.accountFollowed) return "對方已封鎖飛鏢聯賽管理員，無法通知";
  try {
    const channel = await getSystemChannel("register");
    if (!channel.token && !isDryRun()) return "系統官方帳號尚未設定，無法通知";
    await pushMessages(channel, decision.accountLineUserId, [R.rejectedNotice(teamName)]);
    return "已由飛鏢聯賽管理員通知對方";
  } catch (err) {
    return `通知失敗（${err instanceof Error ? err.message : String(err)}）`;
  }
}
