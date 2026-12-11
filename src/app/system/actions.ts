"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fetchBotInfo, getWebhook, isDryRun, setWebhook, testWebhook } from "@/lib/line";
import {
  clearSystemChannel,
  getSystemChannel,
  isSystemChannel,
  requireSystemAdmin,
  rotateAdminBindCode,
  saveSystemChannel,
  setBasicId,
  systemLogIn,
  systemLogOut,
} from "@/lib/system";
import { sql } from "@/lib/db";
import { ensureDailyClock } from "@/lib/clock";
import {
  addItem,
  createSystemLeague,
  deleteItem,
  deleteLeague,
  getLeague,
  moveItem,
  parseItem,
  parseLeague,
  updateItem,
  updateLeague,
} from "@/lib/leagues";
import { applyRichMenu, ensureSystemRichMenu, hideAdminMenu } from "@/lib/richmenu";
import { getLineChannel, getTeam } from "@/lib/teams";
import { webhookUrlFor } from "@/lib/urls";

const SETTINGS = "/system/settings";

function back(path: string, kind: "error" | "ok", message: string): never {
  revalidatePath("/system", "layout");
  redirect(`${path}?${kind}=${encodeURIComponent(message)}`);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function text(formData: FormData, key: string): string {
  return String(formData.get(key) ?? "").trim();
}

export async function systemLoginAction(formData: FormData) {
  const login = text(formData, "login");
  const ok = await systemLogIn(login, String(formData.get("password") ?? ""));
  redirect(ok ? "/system" : `/admin_login?error=1&login=${encodeURIComponent(login.slice(0, 32))}`);
}

export async function systemLogoutAction() {
  await systemLogOut();
  redirect("/admin_login");
}

export async function saveSystemChannelAction(kind: string, formData: FormData) {
  await requireSystemAdmin();
  if (!isSystemChannel(kind)) back(SETTINGS, "error", "不認得的官方帳號");
  const secret = text(formData, "secret");
  const token = text(formData, "token");
  const webhookUrl = text(formData, "webhook_url");
  if (secret && !/^[0-9a-f]{32}$/i.test(secret)) back(SETTINGS, "error", "Channel Secret 應為 32 個英數字");
  if (token && (token.length < 40 || /\s/.test(token))) back(SETTINGS, "error", "Channel Access Token 格式不正確");
  if (webhookUrl && !/^https:\/\/[^\s]+$/.test(webhookUrl)) back(SETTINGS, "error", "Webhook 網址必須以 https:// 開頭");
  await saveSystemChannel(kind, { secret, token, webhookUrl });
  // back() 以拋出 NEXT_REDIRECT 跳轉，不能放在 try 裡，否則會被 catch 當成驗證失敗。
  if (token && !isDryRun()) {
    let bot: { displayName: string; basicId: string };
    try {
      bot = await fetchBotInfo(await getSystemChannel(kind));
      await setBasicId(kind, bot.basicId);
    } catch (err) {
      back(SETTINGS, "error", `已儲存，但 Token 驗證失敗：${errorMessage(err)}`);
    }
    const menu = await ensureSystemRichMenu(true);
    back(
      SETTINGS,
      "ok",
      `已儲存，Token 驗證成功（${bot.displayName}，${bot.basicId}）${menu.status === "applied" ? "，已套用圖文選單" : `；圖文選單套用失敗：${menu.error ?? ""}`}`,
    );
  }
  if (isDryRun() && secret) await setBasicId(kind, `@${kind}-dev`);
  back(SETTINGS, "ok", "已儲存");
}

export async function clearSystemChannelAction(kind: string) {
  await requireSystemAdmin();
  if (!isSystemChannel(kind)) back(SETTINGS, "error", "不認得的官方帳號");
  await clearSystemChannel(kind);
  back(SETTINGS, "ok", "已清除金鑰");
}

export async function syncSystemWebhook(kind: string) {
  await requireSystemAdmin();
  if (!isSystemChannel(kind)) back(SETTINGS, "error", "不認得的官方帳號");
  const channel = await getSystemChannel(kind);
  if (!channel.token) back(SETTINGS, "error", "請先輸入 Channel Access Token");
  const url = webhookUrlFor(channel);
  try {
    await setWebhook(channel, url);
  } catch (err) {
    back(SETTINGS, "error", `更新失敗：${errorMessage(err)}`);
  }
  back(SETTINGS, "ok", `Webhook 已更新為 ${url}`);
}

/** 請 LINE 對本站送測試請求，並檢查「使用 Webhook」是否開啟。 */
export async function testSystemWebhook(kind: string) {
  await requireSystemAdmin();
  if (!isSystemChannel(kind)) back(SETTINGS, "error", "不認得的官方帳號");
  const channel = await getSystemChannel(kind);
  if (!channel.token) back(SETTINGS, "error", "請先輸入 Channel Access Token");
  let message: string;
  let ok = false;
  try {
    const [info, test] = await Promise.all([getWebhook(channel), testWebhook(channel, webhookUrlFor(channel))]);
    ok = test.success && info.active;
    message = test.success
      ? info.active
        ? "LINE 測試成功，Webhook 已啟用，玩家的訊息會送到本站"
        : "本站可以收到 LINE 的請求，但 LINE 端「使用 Webhook」沒有開啟：請到 LINE Official Account Manager →「設定」→「回應設定」開啟 Webhook、關閉自動回應訊息"
      : `LINE 測試失敗（${test.statusCode} ${test.reason}）：${test.detail}`;
  } catch (err) {
    message = `測試失敗：${errorMessage(err)}`;
  }
  back(SETTINGS, ok ? "ok" : "error", message);
}

export async function rotateAdminCodeAction() {
  await requireSystemAdmin();
  const code = await rotateAdminBindCode();
  back(SETTINGS, "ok", `已產生新的管理員綁定碼 ${code}，舊的綁定碼失效（已登記的管理員不受影響）`);
}

/** 圖文選單只由系統管理員套用到各隊的官方帳號。 */
export async function applyTeamRichMenuAction(teamId: string) {
  await requireSystemAdmin();
  const path = `/system/teams/${teamId}`;
  const team = await getTeam(teamId);
  if (!team) back("/system", "error", "找不到隊伍");
  const channel = await getLineChannel(team.id);
  if (!channel.token) back(path, "error", "這個隊伍還沒設定 Channel Access Token");
  try {
    await applyRichMenu(channel);
  } catch (err) {
    back(path, "error", `套用失敗：${errorMessage(err)}`);
  }
  back(path, "ok", `已套用到「${team.name}」的官方帳號，所有好友的聊天室下方都會出現選單（手機可能要重新開啟聊天室）`);
}

export async function applySystemRichMenuAction() {
  await requireSystemAdmin();
  const result = await ensureSystemRichMenu(true);
  if (result.status !== "applied") back(SETTINGS, "error", `套用失敗：${result.error ?? ""}`);
  back(SETTINGS, "ok", "已套用系統官方帳號的圖文選單（玩家選單＋管理員選單），手機可能要重新開啟聊天室");
}

export async function removeSystemAdmin(lineUserId: string) {
  await requireSystemAdmin();
  await sql`DELETE FROM system_admins WHERE line_user_id = ${lineUserId}`;
  await hideAdminMenu(lineUserId);
  back(SETTINGS, "ok", "已移除這位管理員，之後不會再收到通知，選單改回玩家選單");
}

/** 系統管理員可以刪除任何聯賽（隊伍管理員只能刪除自己隊伍建立的）。 */
export async function deleteLeagueSystemAction(leagueId: string) {
  await requireSystemAdmin();
  const league = await getLeague(leagueId);
  if (!league) back("/system/leagues", "error", "找不到聯賽");
  await deleteLeague(leagueId);
  back("/system/leagues", "ok", `已刪除聯賽「${league.name}」`);
}

// ---- 系統管理員建立與管理聯賽 ----

const leaguePath = (leagueId: string) => `/system/leagues/${leagueId}`;

export async function createLeagueSystemAction(formData: FormData) {
  await requireSystemAdmin();
  const input = parseLeague(formData);
  if ("error" in input) back("/system/leagues", "error", input.error);
  const leagueId = await createSystemLeague(input);
  back(leaguePath(leagueId), "ok", `已建立聯賽「${input.name}」，請新增比賽項目；各隊可在自己的「聯賽」頁參加`);
}

export async function updateLeagueSystemAction(leagueId: string, formData: FormData) {
  await requireSystemAdmin();
  const path = leaguePath(leagueId);
  if (!(await getLeague(leagueId))) back("/system/leagues", "error", "找不到聯賽");
  const input = parseLeague(formData);
  if ("error" in input) back(path, "error", input.error);
  const error = await updateLeague(leagueId, input);
  if (error) back(path, "error", error);
  await ensureDailyClock();
  back(path, "ok", "聯賽資訊已更新，所有參加的隊伍一起生效");
}

export async function addItemSystemAction(leagueId: string, formData: FormData) {
  await requireSystemAdmin();
  const path = leaguePath(leagueId);
  if (!(await getLeague(leagueId))) back("/system/leagues", "error", "找不到聯賽");
  const item = parseItem(formData);
  if ("error" in item) back(path, "error", item.error);
  await addItem(leagueId, item);
  back(path, "ok", `已新增項目「${item.name}」`);
}

export async function updateItemSystemAction(leagueId: string, itemId: string, formData: FormData) {
  await requireSystemAdmin();
  const path = leaguePath(leagueId);
  const item = parseItem(formData);
  if ("error" in item) back(path, "error", item.error);
  if (!(await updateItem(leagueId, itemId, item))) back(path, "error", "找不到項目");
  back(path, "ok", `已更新項目「${item.name}」`);
}

export async function moveItemSystemAction(leagueId: string, itemId: string, direction: -1 | 1) {
  await requireSystemAdmin();
  await moveItem(leagueId, itemId, direction);
  revalidatePath(leaguePath(leagueId));
  redirect(leaguePath(leagueId));
}

export async function deleteItemSystemAction(leagueId: string, itemId: string) {
  await requireSystemAdmin();
  await deleteItem(leagueId, itemId);
  back(leaguePath(leagueId), "ok", "項目已刪除，各隊已排的人員一併移除");
}
