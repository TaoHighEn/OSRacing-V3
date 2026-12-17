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
import { formatDate } from "@/lib/dates";
import { finishLeague, parseStart, startLeague, type StartResult } from "@/lib/league-lifecycle";
import { notifyLeagueStarted } from "@/lib/league-notify";
import { queueLeagueRatings } from "@/lib/ratings/queue";
import { createGameType, deleteGameType, moveGameType, parseGameType, setGameTypeActive, updateGameType } from "@/lib/game-types";
import { parseHandicapSettings, saveLeagueHandicap } from "@/lib/handicap/store";
import { returnLineup } from "@/lib/match-day";
import { describeTeamPush, notifyMatch } from "@/lib/match-notify";
import { getMatch, getMatchDetail } from "@/lib/matches";
import {
  createLeague,
  deleteLeague,
  getLeague,
  parseItem,
  parseLeague,
  saveItems,
  updateLeague,
  type ItemInput,
} from "@/lib/leagues";
import { applyRichMenu, ensureSystemRichMenu, hideAdminMenu } from "@/lib/richmenu";
import { disableTeam, enableTeam, updateTeamInfo } from "@/lib/team-admin";
import { changePassword, getLineChannel, getTeam, validatePassword, type Team } from "@/lib/teams";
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

// ---- 隊伍管理 ----

const teamPath = (teamId: string) => `/system/teams/${teamId}`;

async function requireTeam(teamId: string): Promise<Team> {
  await requireSystemAdmin();
  return (await getTeam(teamId)) ?? back("/system", "error", "找不到隊伍");
}

export async function updateTeamAction(teamId: string, formData: FormData) {
  const team = await requireTeam(teamId);
  const error = await updateTeamInfo(team.id, {
    name: text(formData, "name"),
    login: text(formData, "login"),
    venueName: text(formData, "venue_name"),
    venueAddress: text(formData, "venue_address"),
  });
  if (error) back(teamPath(team.id), "error", error);
  back(teamPath(team.id), "ok", "隊伍資料已更新");
}

/** 不需要舊密碼。改完後該隊所有裝置都要重新登入。 */
export async function resetTeamPasswordAction(teamId: string, formData: FormData) {
  const team = await requireTeam(teamId);
  const password = String(formData.get("password") ?? "");
  const error = validatePassword(password) ?? (password === String(formData.get("confirm") ?? "") ? null : "兩次輸入的新密碼不一致");
  if (error) back(teamPath(team.id), "error", error);
  await changePassword(team.id, password);
  back(teamPath(team.id), "ok", `「${team.name}」的密碼已變更，請通知該隊用新密碼重新登入`);
}

export async function disableTeamAction(teamId: string) {
  const team = await requireTeam(teamId);
  const result = await disableTeam(team.id);
  if (!result) back(teamPath(team.id), "error", "這個隊伍已經停用");
  await ensureDailyClock();
  back(teamPath(team.id), "ok", `已停用「${team.name}」${result.rejected ? `，並婉拒 ${result.rejected} 筆待確認的入隊申請` : ""}。資料都保留，可以隨時恢復`);
}

export async function enableTeamAction(teamId: string) {
  const team = await requireTeam(teamId);
  if (!(await enableTeam(team.id))) back(teamPath(team.id), "error", "這個隊伍沒有停用");
  await ensureDailyClock();
  back(teamPath(team.id), "ok", `已恢復「${team.name}」，可以用原本的帳號密碼登入`);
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

export async function deleteLeagueSystemAction(leagueId: string) {
  await requireSystemAdmin();
  const league = await getLeague(leagueId);
  if (!league) back("/system/leagues", "error", "找不到聯賽");
  const error = await deleteLeague(leagueId);
  if (error) back(leaguePath(leagueId), "error", error);
  back("/system/leagues", "ok", `已刪除聯賽「${league.name}」`);
}

// ---- 系統管理員建立與管理聯賽 ----

const leaguePath = (leagueId: string) => `/system/leagues/${leagueId}`;

export async function createLeagueSystemAction(formData: FormData) {
  await requireSystemAdmin();
  const input = parseLeague(formData);
  if ("error" in input) back("/system/leagues", "error", input.error);
  const leagueId = await createLeague(input);
  back(leaguePath(leagueId), "ok", `已建立聯賽「${input.name}」，請新增比賽項目；各隊可在自己的「聯賽」頁參加，到齊後再開賽`);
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

/** 比賽項目的修改在開賽後會被拒絕，把原因顯示在聯賽頁。 */
async function itemChange<T>(path: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    back(path, "error", errorMessage(err));
  }
}

/**
 * 比賽項目表單（整份一起儲存）：item_id 是畫面上既有的各局，new_key 是新增的列（三場都沒選的空白列略過），
 * 各局欄位以 i{id}_、n{key}_ 開頭。op：save，或 up:{id}、down:{id}、delete:{id}（先存其他修改再移動／刪除）。
 */
export async function saveItemsSystemAction(leagueId: string, formData: FormData) {
  await requireSystemAdmin();
  const path = leaguePath(leagueId);
  if (!(await getLeague(leagueId))) back("/system/leagues", "error", "找不到聯賽");
  const [verb, target] = String(formData.get("op") ?? "save").split(":");
  const remove = verb === "delete" ? target : null;
  const move = verb === "up" || verb === "down" ? { id: target, direction: (verb === "up" ? -1 : 1) as -1 | 1 } : null;

  const ids = formData.getAll("item_id").map(String);
  const updates: { id: string; item: ItemInput }[] = [];
  for (const id of ids) {
    if (id === remove) continue;
    const item = parseItem(formData, `i${id}_`);
    if ("error" in item) back(path, "error", `第 ${updates.length + 1} 局：${item.error}`);
    updates.push({ id, item });
  }
  const adds: ItemInput[] = [];
  for (const key of formData.getAll("new_key").map(String)) {
    const prefix = `n${key}_`;
    const blank = [1, 2, 3].every((n) => !String(formData.get(`${prefix}game_type_id_${n}`) ?? ""));
    if (blank) continue;
    const item = parseItem(formData, prefix);
    if ("error" in item) back(path, "error", `第 ${updates.length + adds.length + 1} 局：${item.error}`);
    adds.push(item);
  }
  const { added } = await itemChange(path, () => saveItems(leagueId, { updates, adds, remove, move }));
  const done = remove ? "已刪除這一局，各隊已排的人員一併移除" : move ? "已調整順序" : "比賽項目已儲存";
  back(path, "ok", added > 0 ? `${done}（新增 ${added} 局）` : done);
}

// ---- 開賽與賽事 ----

export async function startLeagueAction(leagueId: string, formData: FormData) {
  await requireSystemAdmin();
  const path = leaguePath(leagueId);
  const input = parseStart(formData);
  if ("error" in input) back(path, "error", input.error);
  let result: StartResult;
  // 開賽前更新參賽隊員的等級（背景執行，不等結果）。
  await queueLeagueRatings(leagueId, "開賽前");
  try {
    result = await startLeague(leagueId, input);
  } catch (err) {
    back(path, "error", `無法開賽：${errorMessage(err)}`);
  }
  await ensureDailyClock();
  // 開賽通知：透過各隊 LINE 官方帳號通知隊長、副隊長。失敗不影響開賽，只顯示結果。
  const pushes = await notifyLeagueStarted(leagueId);
  back(
    path,
    "ok",
    `已開賽：${result.teams} 隊、共 ${result.rounds} 輪 ${result.matches} 場，${formatDate(result.firstDate)} 到 ${formatDate(result.lastDate)}。賽程已固定` +
      (pushes.length ? `。開賽通知：${describeTeamPush(pushes)}` : ""),
  );
}

export async function finishLeagueAction(leagueId: string) {
  await requireSystemAdmin();
  if (!(await finishLeague(leagueId))) back(leaguePath(leagueId), "error", "只有開賽中的聯賽可以完賽");
  // 完賽後再更新一次參賽隊員的等級。
  await queueLeagueRatings(leagueId, "完賽後");
  back(leaguePath(leagueId), "ok", "聯賽已完賽");
}

const matchPath = (matchId: string) => `/system/matches/${matchId}`;

export async function returnLineupAction(matchId: string, teamId: string) {
  await requireSystemAdmin();
  try {
    await returnLineup(matchId, teamId);
  } catch (err) {
    back(matchPath(matchId), "error", errorMessage(err));
  }
  back(matchPath(matchId), "ok", "已退回排賽，請該隊修改後重新送出；兩隊都送出後會重新通知雙方隊長");
}

/** 重新傳送目前階段的 LINE 通知：比賽中傳雙方排賽，待確認時傳戰績給還沒確認的隊伍。 */
export async function resendMatchNoticeAction(matchId: string) {
  await requireSystemAdmin();
  const match = await getMatch(matchId);
  if (!match) back("/system/matches", "error", "找不到賽事");
  if (match.status !== "ready" && match.status !== "review") back(matchPath(matchId), "error", "目前沒有需要通知的內容");
  const { confirmed_teams } = await getMatchDetail(match, "all");
  const pushes =
    match.status === "ready"
      ? await notifyMatch(matchId, "lineups")
      : await notifyMatch(matchId, "result", [match.home_team_id, match.away_team_id].filter((id) => !confirmed_teams.includes(id)));
  back(matchPath(matchId), "ok", describeTeamPush(pushes));
}

// ---- 比賽項目清單 ----

const GAMES = "/system/games";

export async function createGameTypeAction(formData: FormData) {
  await requireSystemAdmin();
  const input = parseGameType(formData);
  if ("error" in input) back(GAMES, "error", input.error);
  const error = await createGameType(input);
  if (error) back(GAMES, "error", error);
  back(GAMES, "ok", `已新增比賽項目「${input.name}」`);
}

export async function updateGameTypeAction(id: string, formData: FormData) {
  await requireSystemAdmin();
  const input = parseGameType(formData);
  if ("error" in input) back(GAMES, "error", input.error);
  const error = await updateGameType(id, input);
  if (error) back(GAMES, "error", error);
  back(GAMES, "ok", `已更新「${input.name}」，使用這個項目的聯賽一併更新名稱`);
}

export async function toggleGameTypeAction(id: string, active: boolean) {
  await requireSystemAdmin();
  await setGameTypeActive(id, active);
  back(GAMES, "ok", active ? "已啟用" : "已停用，新增聯賽項目時不會出現在選單；已使用的聯賽不受影響");
}

export async function moveGameTypeAction(id: string, direction: -1 | 1) {
  await requireSystemAdmin();
  await moveGameType(id, direction);
  revalidatePath(GAMES);
  redirect(GAMES);
}

export async function deleteGameTypeAction(id: string) {
  await requireSystemAdmin();
  const error = await deleteGameType(id);
  if (error) back(GAMES, "error", error);
  back(GAMES, "ok", "比賽項目已刪除");
}

// ---- 聯賽讓分設定 ----

export async function saveHandicapAction(leagueId: string, formData: FormData) {
  await requireSystemAdmin();
  const path = leaguePath(leagueId);
  if (!(await getLeague(leagueId))) back("/system/leagues", "error", "找不到聯賽");
  const settings = parseHandicapSettings(formData);
  if ("error" in settings) back(path, "error", settings.error);
  const recomputed = await saveLeagueHandicap(leagueId, settings);
  back(path, "ok", `讓分設定已儲存${recomputed > 0 ? `，比賽中的 ${recomputed} 場已重新計算` : ""}。之後兩隊交換排賽時會依這個設定寫入起始分數`);
}
