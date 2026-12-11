import {
  applyToTeam,
  cancelApplication,
  countPendingApplications,
  currentApplication,
  findAccount,
  listAllApplications,
  listTeamChoices,
  listTeamOverview,
  registerAccount,
  setAccountFollowed,
} from "../accounts";
import { sql } from "../db";
import { playerLabel } from "../db";
import { fetchProfile, isDryRun, multicast, type LineMessage } from "../line";
import { teamBasicId } from "../invite";
import { validateName } from "../players";
import { showAdminMenu } from "../richmenu";
import { getAdminBindCode, getSystemChannel, type SystemChannelKind } from "../system";
import type { LineChannel } from "../teams";
import type { LineEvent } from "./handler";
import * as R from "./register-messages";
import { decodePostback } from "./postback";

// ---- 對話暫存 -----------------------------------------------------------------

type Session = { state: "await_name" } | { state: "await_nickname"; name: string };
const SESSION_MINUTES = 30;

async function getSession(channel: SystemChannelKind, userId: string): Promise<Session | null> {
  const [row] = await sql<{ state: string; data: Record<string, string> }[]>`
    SELECT state, data FROM system_sessions
    WHERE channel = ${channel} AND line_user_id = ${userId} AND updated_at > now() - make_interval(mins => ${SESSION_MINUTES})`;
  return row ? ({ state: row.state, ...row.data } as Session) : null;
}

async function setSession(channel: SystemChannelKind, userId: string, session: Session): Promise<void> {
  const { state, ...data } = session;
  await sql`
    INSERT INTO system_sessions (channel, line_user_id, state, data, updated_at)
    VALUES (${channel}, ${userId}, ${state}, ${sql.json(data)}, now())
    ON CONFLICT (channel, line_user_id) DO UPDATE SET state = EXCLUDED.state, data = EXCLUDED.data, updated_at = now()`;
}

async function clearSession(channel: SystemChannelKind, userId: string): Promise<void> {
  await sql`DELETE FROM system_sessions WHERE channel = ${channel} AND line_user_id = ${userId}`;
}

// ---- 註冊官方帳號 ---------------------------------------------------------------

const REGISTER_COMMANDS: Record<string, "register" | "teams" | "status" | "help"> = {
  註冊: "register",
  修改資料: "register",
  隊伍: "teams",
  選擇主隊: "teams",
  選隊: "teams",
  主隊: "teams",
  我的狀態: "status",
  狀態: "status",
  我的資料: "status",
  說明: "help",
  help: "help",
  選單: "help",
};

async function showStatus(userId: string): Promise<LineMessage[]> {
  const account = await findAccount(userId);
  if (!account) return R.needRegister();
  const app = await currentApplication(account.id);
  const basicId = app?.status === "approved" && !app.bound ? await teamBasicId(app.team_id) : null;
  return [R.status(app, basicId)];
}

async function showTeams(userId: string): Promise<LineMessage[]> {
  const account = await findAccount(userId);
  if (!account) return R.needRegister();
  const app = await currentApplication(account.id);
  if (app && (app.status === "pending" || app.status === "approved")) return [R.applyResult({ kind: "has_active", application: app })];
  return [R.teamList(await listTeamChoices())];
}

async function startRegister(userId: string): Promise<LineMessage[]> {
  const account = await findAccount(userId);
  await setSession("register", userId, { state: "await_name" });
  return [R.askName(account?.name)];
}

async function continueRegister(channel: LineChannel, userId: string, session: Session, input: string): Promise<LineMessage[]> {
  const current = await findAccount(userId);
  if (session.state === "await_name") {
    const error = validateName(input, "姓名", true);
    if (error) return [{ ...R.askName(current?.name), text: `⚠️ ${error}\n請重新輸入姓名：` }];
    await setSession("register", userId, { state: "await_nickname", name: input });
    return [R.askNickname(input, current?.nickname || undefined)];
  }
  const nickname = input === "略過" ? "" : input;
  const error = validateName(nickname, "綽號", false);
  if (error) return [{ ...R.askNickname(session.name), text: `⚠️ ${error}\n請重新輸入綽號：` }];
  const profile = current ? null : await fetchProfile(channel, userId);
  const { account, created } = await registerAccount(userId, session.name, nickname, profile?.displayName ?? "");
  await clearSession("register", userId);
  const app = await currentApplication(account.id);
  return [R.registered(account, created, app?.status === "pending" || app?.status === "approved")];
}

/** 通知所有系統管理員（系統官方帳號推播，計入系統官方帳號的額度）。失敗不影響申請。 */
async function notifyAdmins(message: LineMessage): Promise<void> {
  try {
    const channel = await getSystemChannel("register");
    if (!channel.token && !isDryRun()) return;
    const admins = await sql<{ line_user_id: string }[]>`SELECT line_user_id FROM system_admins WHERE line_followed`;
    if (admins.length > 0) await multicast(channel, admins.map((a) => a.line_user_id), [message]);
  } catch (err) {
    console.error("[admin] 通知系統管理員失敗：", err);
  }
}

async function apply(userId: string, teamId: string): Promise<LineMessage[]> {
  const account = await findAccount(userId);
  if (!account) return R.needRegister();
  const result = await applyToTeam(account.id, teamId);
  if (result.kind === "applied") {
    const pending = await countPendingApplications(result.application.team_id);
    await notifyAdmins(R.adminNewApplication(playerLabel(account), result.application.team_name, pending));
  }
  return [R.applyResult(result)];
}

async function registerText(channel: LineChannel, userId: string, raw: string): Promise<LineMessage[]> {
  const input = raw.trim();
  const session = await getSession("register", userId);
  if (session) {
    if (input === "取消") {
      await clearSession("register", userId);
      return [R.cancelled()];
    }
    return continueRegister(channel, userId, session, input);
  }
  switch (REGISTER_COMMANDS[input] ?? REGISTER_COMMANDS[input.toLowerCase()]) {
    case "register":
      return startRegister(userId);
    case "teams":
      return showTeams(userId);
    case "status":
      return showStatus(userId);
    case "help":
      return [R.help()];
  }
  const account = await findAccount(userId);
  return account ? [R.help()] : R.welcome(null);
}

async function registerPostback(userId: string, raw: string): Promise<LineMessage[]> {
  const data = decodePostback(raw);
  if (!data) return [R.help()];
  if (data.a !== "register") await clearSession("register", userId);
  switch (data.a) {
    case "register":
      return startRegister(userId);
    case "teams":
      return showTeams(userId);
    case "status":
      return showStatus(userId);
    case "apply":
      return apply(userId, data.t);
    case "cancel_apply": {
      const account = await findAccount(userId);
      if (!account) return R.needRegister();
      const app = await currentApplication(account.id);
      if (app?.status !== "pending") return [R.cancelDone(null)];
      return [R.cancelConfirm(app.team_name)];
    }
    case "cancel_yes": {
      const account = await findAccount(userId);
      if (!account) return R.needRegister();
      return [R.cancelDone(await cancelApplication(account.id))];
    }
    default:
      return [R.help()];
  }
}

async function handleRegisterEvent(channel: LineChannel, userId: string, event: LineEvent): Promise<LineMessage[]> {
  switch (event.type) {
    case "follow": {
      await setAccountFollowed(userId, true);
      return R.welcome(await findAccount(userId));
    }
    case "unfollow":
      await setAccountFollowed(userId, false);
      await clearSession("register", userId);
      return [];
    case "message":
      if (event.message?.type !== "text") return [R.help()];
      return registerText(channel, userId, event.message.text ?? "");
    case "postback":
      return registerPostback(userId, event.postback?.data ?? "");
    default:
      return [];
  }
}

// ---- 系統管理員（同一個官方帳號） -------------------------------------------------
// 系統管理員也是這個官方帳號的好友：傳「綁定 <管理員綁定碼>」登記後，新的入隊申請會推播給他，
// 並可以用「待確認申請」「隊伍狀況」查詢。

const BIND = /^綁定\s*([A-Za-z0-9]{4,12})$/;

async function isAdmin(userId: string): Promise<boolean> {
  const [row] = await sql`SELECT 1 FROM system_admins WHERE line_user_id = ${userId}`;
  return Boolean(row);
}

async function adminPending(): Promise<LineMessage> {
  const apps = await listAllApplications(["pending"], 30);
  if (apps.length === 0) return R.adminText("目前沒有待確認的入隊申請。");
  const lines = apps.map((a) => `・${playerLabel(a)} → ${a.team_name}`);
  return R.adminText(`📥 待確認的入隊申請（${apps.length}）\n${lines.join("\n")}\n\n由各隊在主控台「入隊申請」確認。`);
}

async function adminTeams(): Promise<LineMessage> {
  const teams = await listTeamOverview();
  const lines = teams.map((t) => `・${t.name}：${t.bound} 位隊員${t.pending_applications ? `，${t.pending_applications} 筆待確認` : ""}${t.line_configured ? "" : "（LINE 未設定）"}`);
  return R.adminText(`🏠 隊伍狀況（${teams.length}）\n${lines.join("\n")}`);
}

/** 綁定碼與管理員指令。不是這類訊息回傳 null。 */
async function adminText(channel: LineChannel, userId: string, input: string): Promise<LineMessage[] | null> {
  const bind = BIND.exec(input);
  if (bind) {
    if (bind[1].toUpperCase() !== (await getAdminBindCode())) {
      return [R.text("管理員綁定碼不正確。")];
    }
    const profile = await fetchProfile(channel, userId);
    await sql`
      INSERT INTO system_admins (line_user_id, line_display_name) VALUES (${userId}, ${profile?.displayName ?? ""})
      ON CONFLICT (line_user_id) DO UPDATE SET line_followed = TRUE`;
    // 改顯示管理員選單（待確認申請、隊伍狀況…）。
    await showAdminMenu(userId);
    return [R.adminText("✅ 已登記為系統管理員，新的入隊申請會在這裡通知你。\n下方選單已換成管理員選單（可能要重新開啟聊天室）。\n指令：待確認申請、隊伍狀況")];
  }
  if (input !== "待確認申請" && input !== "隊伍狀況") return null;
  if (!(await isAdmin(userId))) return null;
  return [input === "待確認申請" ? await adminPending() : await adminTeams()];
}

/** 處理系統官方帳號的一個事件，回傳要回覆的訊息。只處理一對一聊天。 */
export async function handleSystemEvent(_kind: SystemChannelKind, channel: LineChannel, event: LineEvent): Promise<LineMessage[]> {
  const userId = event.source?.type === "user" ? event.source.userId : undefined;
  if (!userId) return [];
  if (event.type === "follow" || event.type === "unfollow") {
    await sql`UPDATE system_admins SET line_followed = ${event.type === "follow"} WHERE line_user_id = ${userId}`;
  }
  if (event.type === "message" && event.message?.type === "text" && !(await getSession("register", userId))) {
    const reply = await adminText(channel, userId, (event.message.text ?? "").trim());
    if (reply) return reply;
  }
  return handleRegisterEvent(channel, userId, event);
}
