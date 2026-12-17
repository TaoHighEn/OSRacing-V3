import { joinRequest } from "./bot/match-messages";
import { decision as decisionMessage } from "./bot/messages";
import { playerLabel, sql } from "./db";
import { pushMessages } from "./line";
import { decideRequest, getRequestInfo, type Decision, type RequestStatus } from "./memberships";
import { listOfficers, pushToOfficers, ROLE_LABEL, type OfficerPush } from "./officers";
import { getLineChannel } from "./teams";

// 聯賽申請（成員申請加入本隊參加的聯賽），流程比照入隊申請：
// 1. 成員在本隊官方帳號按「申請加入」→ 本隊官方帳號推播給隊長、副隊長、機器人擁有人確認。
// 2. 收到通知的人其中一位在 LINE 按核准／婉拒（主控台也可以處理）→ 本隊官方帳號通知申請人。

/** 推播聯賽申請給隊長、副隊長、機器人擁有人，並記下送達的人（之後換了隊長，收到通知的人仍可以審核）。 */
export async function announceJoinRequest(teamId: string, raceId: string, playerId: string): Promise<OfficerPush> {
  const info = await getRequestInfo(teamId, raceId, playerId);
  if (!info || info.status !== "pending") return { sent: [], failed: ["找不到申請"] };
  const push = await pushToOfficers(teamId, [joinRequest(raceId, playerId, info)], { withOwner: true });
  await sql`
    UPDATE race_join_requests SET notified_line_user_ids = ${push.sentTo ?? []}
    WHERE race_id = ${raceId} AND player_id = ${playerId}`;
  return push;
}

/**
 * 可以在 LINE 上審核這筆聯賽申請的人：收到通知的人，以及目前的隊長、副隊長、機器人擁有人。
 * 回傳顯示用的身分（例如「隊長 王小明」），沒有權限時回傳 null。
 */
export async function findJoinReviewer(teamId: string, raceId: string, playerId: string, lineUserId: string): Promise<string | null> {
  const officer = (await listOfficers(teamId, { withOwner: true })).find((o) => o.line_user_id === lineUserId);
  if (officer) return `${ROLE_LABEL[officer.role]} ${officer.label}`;
  const info = await getRequestInfo(teamId, raceId, playerId);
  if (!info?.notified_line_user_ids.includes(lineUserId)) return null;
  const [reviewer] = await sql<{ name: string; nickname: string }[]>`
    SELECT name, nickname FROM players WHERE team_id = ${teamId} AND line_user_id = ${lineUserId}`;
  return reviewer ? `收到通知的 ${playerLabel(reviewer)}` : "收到通知的成員";
}

export type JoinDecideOutcome =
  | { kind: "decided"; decision: Decision; note: string }
  | { kind: "already"; name: string; raceName: string; status: RequestStatus; decidedBy: string }
  | { kind: "not_found" };

/** 審核並用本隊官方帳號通知申請人。by：決定的人，例如「隊長 王小明」或「主控台」。 */
export async function decideJoinAndNotify(teamId: string, raceId: string, playerId: string, approve: boolean, by: string): Promise<JoinDecideOutcome> {
  const decision = await decideRequest(teamId, raceId, playerId, approve, by);
  if (!decision) {
    const info = await getRequestInfo(teamId, raceId, playerId);
    return info
      ? { kind: "already", name: playerLabel(info), raceName: info.race_name, status: info.status, decidedBy: info.decided_by }
      : { kind: "not_found" };
  }
  let note = "對方尚未綁定或已封鎖本隊官方帳號，無法用 LINE 通知";
  if (decision.lineUserId && decision.followed) {
    try {
      await pushMessages(await getLineChannel(teamId), decision.lineUserId, [decisionMessage(decision.raceName, approve)]);
      note = "已透過 LINE 通知對方";
    } catch (err) {
      note = `LINE 通知失敗（${err instanceof Error ? err.message : String(err)}）`;
    }
  }
  return { kind: "decided", decision, note };
}
