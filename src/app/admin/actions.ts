"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { logOut, requireAdmin, startSession } from "@/lib/auth";
import { bindPlayerLine, endApplicationForPlayer, removeFromTeam, unbindPlayerLine } from "@/lib/accounts";
import { decideAndNotify } from "@/lib/application-flow";
import { decision, testMessage } from "@/lib/bot/messages";
import { ensureDailyClock } from "@/lib/clock";
import { ensureTeamRichMenu } from "@/lib/richmenu";
import { formatDate, validateSignupTimes } from "@/lib/dates";
import { applyTimesToOpenEvents, joinLeague, leaveLeague, saveLineup, sendLineup } from "@/lib/leagues";
import { sql } from "@/lib/db";
import { LINEUP_LOCKED_TEXT, recordEntry } from "@/lib/entries";
import { fetchBotInfo, isDryRun, pushMessages, setWebhook } from "@/lib/line";
import { decideRequest } from "@/lib/memberships";
import { submitLineup, type MatchChange } from "@/lib/match-day";
import { describeTeamPush, notifyChange } from "@/lib/match-notify";
import { openMatchEvent, remindPending, sendNextEvent } from "@/lib/notify";
import { saveOfficers, saveVenue } from "@/lib/officers";
import { LEVEL_MAX, validateName } from "@/lib/players";
import { queuePlayerRatings } from "@/lib/ratings/queue";
import {
  changePassword,
  clearLineCredentials,
  getLineChannel,
  getPasswordHash,
  renameTeam,
  saveLineSettings,
  findChannelOwner,
  validatePassword,
  validateTeamName,
} from "@/lib/teams";
import { verifyPassword } from "@/lib/secrets";
import { webhookUrlFor } from "@/lib/urls";

function back(path: string, kind: "error" | "ok", message: string): never {
  revalidatePath("/admin", "layout");
  redirect(`${path}?${kind}=${encodeURIComponent(message)}`);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function text(formData: FormData, key: string): string {
  return String(formData.get(key) ?? "").trim();
}

// 表單值會直接進 BIGINT 參數，非數字會讓查詢炸成 500，先擋掉。
function ids(formData: FormData, key: string): string[] {
  return formData.getAll(key).map(String).filter((v) => /^\d+$/.test(v));
}

/** 資料是否屬於目前登入的隊伍。所有帶 ID 的操作都要先檢查，避免操作到其他隊伍的資料。 */
async function owns(table: "races" | "players" | "race_events", id: string, teamId: string): Promise<boolean> {
  if (!/^\d+$/.test(id)) return false;
  const rows = await sql`SELECT 1 FROM ${sql(table)} WHERE id = ${id} AND team_id = ${teamId}`;
  return rows.length > 0;
}

async function requireOwn(table: "races" | "players" | "race_events", id: string, teamId: string, path: string) {
  if (!(await owns(table, id, teamId))) back(path, "error", "找不到資料，或不屬於你的隊伍");
}

/** 表單帶回的返回路徑，只接受後台內的路徑。 */
function backPath(formData: FormData, fallback: string): string {
  const path = text(formData, "back");
  return /^\/admin(\/[\w/-]*)?$/.test(path) ? path : fallback;
}

export async function logoutAction() {
  await logOut();
  redirect("/");
}

// ---- 聯賽 ----
// 聯賽的建立、賽制與開賽都在系統管理（src/app/system），隊伍只能在待開賽時參加或退出。

export async function joinLeagueAction(leagueId: string) {
  const team = await requireAdmin();
  const raceId = /^\d+$/.test(leagueId) ? await joinLeague(team.id, leagueId) : null;
  if (!raceId) back("/admin/races", "error", "只能參加待開賽的聯賽；這個聯賽已開賽或不存在");
  back(`/admin/races/${raceId}`, "ok", "已參加聯賽，請設定本隊的登記時間與成員。系統管理員開賽後會產生賽程");
}

export async function leaveLeagueAction(raceId: string) {
  const team = await requireAdmin();
  await requireOwn("races", raceId, team.id, "/admin/races");
  if (!(await leaveLeague(team.id, raceId))) back(`/admin/races/${raceId}`, "error", "聯賽已開賽，賽程已固定，不能退出；如有疑問請洽系統管理員");
  back("/admin/races", "ok", "已退出聯賽");
}

/** 本隊的登記設定：登記開始時間（發送通知）、登記截止時間、啟用。 */
export async function updateRaceSettings(raceId: string, formData: FormData) {
  const team = await requireAdmin();
  const path = `/admin/races/${raceId}`;
  await requireOwn("races", raceId, team.id, path);
  const [race] = await sql<{ start_time: string }[]>`SELECT start_time FROM races WHERE id = ${raceId}`;
  const notifyTime = text(formData, "notify_time");
  const deadline = text(formData, "signup_deadline") || null;
  const error = validateSignupTimes(race.start_time, notifyTime, deadline);
  if (error) back(path, "error", error);
  await sql`
    UPDATE races SET notify_time = ${notifyTime}, signup_deadline = ${deadline}, active = ${formData.get("active") === "on"}
    WHERE id = ${raceId}`;
  await applyTimesToOpenEvents(raceId, race.start_time, deadline);
  await ensureDailyClock();
  back(path, "ok", "本隊的登記設定已更新");
}

// ---- 出賽安排 ----

export async function saveLineupAction(eventId: string, formData: FormData) {
  const team = await requireAdmin();
  const path = `/admin/events/${eventId}/lineup`;
  const assignments = new Map<string, string>();
  for (const [key, value] of formData.entries()) {
    const m = /^slot_(\d+)_(\d+)$/.exec(key);
    const v = String(value);
    if (m && (v === "" || /^\d+$/.test(v))) assignments.set(`${m[1]}:${m[2]}`, v);
  }
  try {
    await saveLineup(team.id, eventId, assignments);
  } catch (err) {
    back(path, "error", errorMessage(err));
  }
  back(path, "ok", "出賽安排已儲存");
}

export async function sendLineupAction(eventId: string) {
  const team = await requireAdmin();
  const path = `/admin/events/${eventId}/lineup`;
  let result: { sent: number; unreachable: string[] };
  try {
    result = await sendLineup(team.id, eventId);
  } catch (err) {
    back(path, "error", `傳送失敗：${errorMessage(err)}`);
  }
  back(
    path,
    "ok",
    `已透過本隊 LINE 傳送出賽安排給 ${result.sent} 位隊友${result.unreachable.length ? `；收不到：${result.unreachable.join("、")}` : ""}`,
  );
}

/** 開啟某場對戰的場次，開始登記與排賽。 */
export async function openMatchAction(matchId: string) {
  const team = await requireAdmin();
  let eventId: string;
  try {
    eventId = await openMatchEvent(team.id, matchId);
  } catch (err) {
    back("/admin/matches", "error", errorMessage(err));
  }
  revalidatePath("/admin", "layout");
  redirect(`/admin/events/${eventId}/lineup`);
}

/** 把排賽送到系統。兩隊都送出後，透過各隊 LINE 把雙方排賽傳給隊長、副隊長。 */
export async function submitLineupAction(eventId: string) {
  const team = await requireAdmin();
  const path = `/admin/events/${eventId}/lineup`;
  let change: MatchChange;
  try {
    change = await submitLineup(team.id, eventId);
  } catch (err) {
    back(path, "error", `送出失敗：${errorMessage(err)}`);
  }
  if (!change.exchanged) back(path, "ok", "排賽已送到系統，等對手也送出後，會把雙方排賽傳給兩隊隊長。對手送出前可以修改後重送");
  back(path, "ok", `雙方排賽已完成。${describeTeamPush(await notifyChange(change))}`);
}

/** 直接設定聯賽成員。被加入的人若有待審核申請，一併標記為核准。 */
export async function setRacePlayers(id: string, formData: FormData) {
  const team = await requireAdmin();
  await requireOwn("races", id, team.id, "/admin/races");
  const playerIds = ids(formData, "player_ids");
  await sql.begin(async (tx) => {
    await tx`DELETE FROM race_players WHERE race_id = ${id}`;
    // 只接受本隊成員。
    for (const playerId of playerIds) {
      await tx`
        INSERT INTO race_players (race_id, player_id)
        SELECT ${id}, id FROM players WHERE id = ${playerId} AND team_id = ${team.id}
        ON CONFLICT DO NOTHING`;
    }
    await tx`
      UPDATE race_join_requests SET status = 'approved', decided_at = now()
      WHERE race_id = ${id} AND status = 'pending'
        AND player_id IN (SELECT player_id FROM race_players WHERE race_id = ${id})`;
  });
  back(`/admin/races/${id}`, "ok", "成員已更新");
}

export async function sendNext(id: string) {
  const team = await requireAdmin();
  const path = `/admin/races/${id}`;
  let result: { date: string; recipients: number };
  try {
    result = await sendNextEvent(team.id, id);
  } catch (err) {
    back(path, "error", `發送失敗：${errorMessage(err)}`);
  }
  back(path, "ok", `已將 ${formatDate(result.date)} 的比賽通知發送給 ${result.recipients} 位成員`);
}

export async function remindEvent(eventId: string, formData: FormData) {
  const team = await requireAdmin();
  const path = backPath(formData, "/admin");
  let n: number;
  try {
    n = await remindPending(team.id, eventId);
  } catch (err) {
    back(path, "error", `提醒失敗：${errorMessage(err)}`);
  }
  back(path, "ok", `已提醒 ${n} 位尚未回覆的成員`);
}

/** 管理員代成員登記。 */
export async function adminRespond(eventId: string, formData: FormData) {
  const team = await requireAdmin();
  const path = backPath(formData, "/admin");
  const playerId = text(formData, "player_id");
  const status = text(formData, "status");
  if (!/^\d+$/.test(playerId) || (status !== "yes" && status !== "no")) back(path, "error", "資料不正確");
  const result = await recordEntry(team.id, eventId, playerId, status, "admin");
  if (result === "closed") back(path, "error", "這一場已截止，無法修改");
  if (result === "locked") back(path, "error", LINEUP_LOCKED_TEXT);
  if (result === "not_member") back(path, "error", "這位成員已不在聯賽中");
  revalidatePath(path);
  redirect(path);
}

// ---- 加入申請 ----

export async function decideJoin(raceId: string, playerId: string, approve: boolean, formData: FormData) {
  const team = await requireAdmin();
  const path = backPath(formData, "/admin/requests");
  const result = await decideRequest(team.id, raceId, playerId, approve);
  if (!result) back(path, "error", "這筆申請已處理過");
  let note = "";
  if (result.lineUserId && result.followed) {
    try {
      await pushMessages(await getLineChannel(team.id), result.lineUserId, [decision(result.raceName, approve)]);
      note = "，已透過 LINE 通知";
    } catch (err) {
      note = `，但 LINE 通知失敗（${errorMessage(err)}）`;
    }
  }
  back(path, "ok", `${approve ? "已核准" : "已婉拒"}加入「${result.raceName}」${note}`);
}

// ---- 入隊申請 ----

export async function decideTeamApplication(applicationId: string, approve: boolean) {
  const team = await requireAdmin();
  const path = "/admin/applications";
  const outcome = await decideAndNotify(team, applicationId, approve, "主控台");
  if (outcome.kind !== "decided") {
    back(path, "error", outcome.kind === "already" && outcome.decidedBy ? `這筆申請已由${outcome.decidedBy}處理過` : "這筆申請已處理過");
  }
  const { decision: result, note } = outcome;
  if (!approve) back(path, "ok", `已婉拒 ${result.name} 的申請。${note}，對方可以改申請其他隊伍。`);
  back(
    path,
    "ok",
    result.bound
      ? `已核准 ${result.name} 加入，對方已是本隊官方帳號好友，已自動綁定。${note}。`
      : `已核准 ${result.name} 加入。${note}；對方加入好友後會自動綁定，若沒有自動綁定，請在下方「待綁定」手動選擇。`,
  );
}

export async function removeMember(playerId: string) {
  const team = await requireAdmin();
  await requireOwn("players", playerId, team.id, "/admin/players");
  if (!(await removeFromTeam(team.id, playerId))) back(`/admin/players/${playerId}`, "error", "這位成員不是經由入隊申請加入的");
  back(`/admin/players/${playerId}`, "ok", "已移出隊伍：已退出所有聯賽、與 LINE 脫鉤，出賽紀錄保留。對方現在可以申請其他隊伍。");
}

// ---- 綁定本隊官方帳號 ----

export async function bindPlayerAction(playerId: string, formData: FormData) {
  const team = await requireAdmin();
  const path = backPath(formData, `/admin/players/${playerId}`);
  const lineUserId = text(formData, "line_user_id");
  if (!lineUserId) back(path, "error", "請選擇要綁定的 LINE 好友");
  if (!(await bindPlayerLine(team.id, playerId, lineUserId))) back(path, "error", "綁定失敗：這位成員已綁定，或這個 LINE 帳號已綁定其他成員");
  back(path, "ok", "已綁定，之後比賽通知會從本隊官方帳號發送給他");
}

export async function unbindPlayerAction(playerId: string) {
  const team = await requireAdmin();
  const path = `/admin/players/${playerId}`;
  if (!(await unbindPlayerLine(team.id, playerId))) back(path, "error", "這位成員沒有綁定 LINE");
  back(path, "ok", "已解除綁定，這個 LINE 帳號回到「尚未綁定的好友」，可以重新綁定");
}

// ---- 成員 ----

function parsePlayer(formData: FormData) {
  const name = text(formData, "name");
  const nickname = text(formData, "nickname");
  const level = text(formData, "level");
  const error =
    validateName(name, "姓名", true) ??
    validateName(nickname, "綽號", false) ??
    (level.length > LEVEL_MAX ? `等級最多 ${LEVEL_MAX} 個字` : null);
  return { name, nickname, level, note: text(formData, "note"), error };
}

export async function createPlayer(formData: FormData) {
  const team = await requireAdmin();
  const path = "/admin/players";
  const player = parsePlayer(formData);
  if (player.error) back(path, "error", player.error);
  const raceIds = ids(formData, "race_ids");
  const playerId = await sql.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO players (team_id, name, nickname, note, level, level_updated_at)
      VALUES (${team.id}, ${player.name}, ${player.nickname}, ${player.note}, ${player.level}, ${player.level ? sql`now()` : null})
      RETURNING id`;
    for (const raceId of raceIds) {
      await tx`
        INSERT INTO race_players (race_id, player_id)
        SELECT id, ${row.id} FROM races WHERE id = ${raceId} AND team_id = ${team.id}
        ON CONFLICT DO NOTHING`;
    }
    return row.id;
  });
  await queuePlayerRatings([playerId], "後台新增成員");
  back(path, "ok", `已新增成員「${player.name}」（尚未綁定 LINE，收不到通知）`);
}

/**
 * 修改姓名、綽號、備註只改同一筆成員（player id 不變），
 * 所有參加回覆與名單都以 id 關聯，顯示時讀目前的名稱，所以改名不會影響任何回覆。
 */
export async function updatePlayer(id: string, formData: FormData) {
  const team = await requireAdmin();
  const path = `/admin/players/${id}`;
  await requireOwn("players", id, team.id, "/admin/players");
  const player = parsePlayer(formData);
  if (player.error) back(path, "error", player.error);
  const raceIds = ids(formData, "race_ids");
  const [before] = await sql<{ name: string }[]>`SELECT name FROM players WHERE id = ${id}`;
  await sql.begin(async (tx) => {
    await tx`
      UPDATE players SET name = ${player.name}, nickname = ${player.nickname}, note = ${player.note} WHERE id = ${id}`;
    // 等級有改才更新來源與時間，保留日後由其他來源匯入的紀錄。
    await tx`
      UPDATE players SET level = ${player.level}, level_source = 'manual', level_updated_at = now()
      WHERE id = ${id} AND level <> ${player.level}`;
    // 只調整有變動的聯賽，沒變的成員關係保持原樣。
    await tx`DELETE FROM race_players WHERE player_id = ${id} AND NOT (race_id = ANY(${raceIds}::bigint[]))`;
    for (const raceId of raceIds) {
      await tx`
        INSERT INTO race_players (race_id, player_id)
        SELECT id, ${id} FROM races WHERE id = ${raceId} AND team_id = ${team.id}
        ON CONFLICT DO NOTHING`;
    }
    await tx`
      UPDATE race_join_requests SET status = 'approved', decided_at = now()
      WHERE player_id = ${id} AND status = 'pending'
        AND race_id IN (SELECT race_id FROM race_players WHERE player_id = ${id})`;
  });
  if (before && before.name !== player.name) await queuePlayerRatings([id], "成員改名");
  back(path, "ok", "成員資料已更新");
}

export async function deletePlayer(id: string) {
  const team = await requireAdmin();
  await requireOwn("players", id, team.id, "/admin/players");
  await endApplicationForPlayer(team.id, id);
  await sql`DELETE FROM players WHERE id = ${id}`;
  back("/admin/players", "ok", "成員已刪除");
}

// ---- LINE ----

const SETTINGS = "/admin/settings";

/** 儲存隊伍的 LINE Channel 設定。金鑰欄位留空表示不變更。儲存後用新的 Token 驗證一次。 */
export async function saveLineSettingsAction(formData: FormData) {
  const team = await requireAdmin();
  const secret = text(formData, "secret");
  const token = text(formData, "token");
  const webhookUrl = text(formData, "webhook_url");
  if (secret && !/^[0-9a-f]{32}$/i.test(secret)) back(SETTINGS, "error", "Channel Secret 應為 32 個英數字");
  if (token && (token.length < 40 || /\s/.test(token))) back(SETTINGS, "error", "Channel Access Token 格式不正確");
  if (webhookUrl && !/^https:\/\/[^\s]+$/.test(webhookUrl)) back(SETTINGS, "error", "Webhook 網址必須以 https:// 開頭");
  const usedBy = await findChannelOwner(team.id, { secret, token });
  if (usedBy) back(SETTINGS, "error", `這組 LINE 金鑰已經是${usedBy}在使用的官方帳號。每一隊要用自己的官方帳號，請確認是不是貼錯了。`);
  await saveLineSettings(team.id, { secret, token, webhookUrl });

  // back() 以拋出 NEXT_REDIRECT 跳轉，不能放在 try 裡，否則會被 catch 當成驗證失敗。
  if (token && !isDryRun()) {
    let name: string;
    try {
      name = (await fetchBotInfo(await getLineChannel(team.id))).displayName;
    } catch (err) {
      back(SETTINGS, "error", `已儲存，但 Token 驗證失敗：${errorMessage(err)}`);
    }
    // 換了 Token（新的官方帳號）就立刻套用本隊的圖文選單，所有好友都會看到。
    const menu = await ensureTeamRichMenu(team.id, true);
    back(
      SETTINGS,
      "ok",
      `已儲存，Token 驗證成功（${name}）${menu.status === "applied" ? "，已套用圖文選單" : `；圖文選單套用失敗：${menu.error ?? ""}`}`,
    );
  }
  back(SETTINGS, "ok", "LINE 設定已儲存");
}

export async function clearLineSettingsAction() {
  const team = await requireAdmin();
  await clearLineCredentials(team.id);
  back(SETTINGS, "ok", "已清除 Channel Secret 與 Access Token");
}

export async function syncWebhook() {
  const team = await requireAdmin();
  const channel = await getLineChannel(team.id);
  const url = webhookUrlFor(channel);
  if (!channel.token) back(SETTINGS, "error", "請先輸入 Channel Access Token");
  try {
    await setWebhook(channel, url);
  } catch (err) {
    back(SETTINGS, "error", `更新失敗：${errorMessage(err)}`);
  }
  back(SETTINGS, "ok", `Webhook 已更新為 ${url}`);
}


export async function sendTestMessage(formData: FormData) {
  const team = await requireAdmin();
  const playerId = text(formData, "player_id");
  const [player] = await sql<{ name: string; line_user_id: string }[]>`
    SELECT name, line_user_id FROM players
    WHERE id = ${/^\d+$/.test(playerId) ? playerId : null} AND team_id = ${team.id} AND line_user_id IS NOT NULL`;
  if (!player) back(SETTINGS, "error", "請選擇已註冊 LINE 的成員");
  try {
    await pushMessages(await getLineChannel(team.id), player.line_user_id, [testMessage(team.name)]);
  } catch (err) {
    back(SETTINGS, "error", `傳送失敗：${errorMessage(err)}`);
  }
  back(SETTINGS, "ok", `測試訊息已傳給 ${player.name}`);
}

// ---- 隊伍 ----

export async function renameTeamAction(formData: FormData) {
  const team = await requireAdmin();
  const name = text(formData, "name");
  const error = validateTeamName(name);
  if (error) back(SETTINGS, "error", error);
  await renameTeam(team.id, name);
  back(SETTINGS, "ok", `隊伍名稱已改為「${name}」`);
}

export async function saveOfficersAction(formData: FormData) {
  const team = await requireAdmin();
  const error = await saveOfficers(team.id, {
    captainId: text(formData, "captain_id"),
    viceId: text(formData, "vice_id"),
    ownerLineUserId: text(formData, "owner_line_user_id"),
  });
  if (error) back(SETTINGS, "error", error);
  back(SETTINGS, "ok", "隊長與副隊長已更新");
}

export async function saveVenueAction(formData: FormData) {
  const team = await requireAdmin();
  const error = await saveVenue(team.id, text(formData, "venue_name"), text(formData, "venue_address"));
  if (error) back(SETTINGS, "error", error);
  back(SETTINGS, "ok", "主店資料已更新，賽程上的地址一起生效");
}

export async function changePasswordAction(formData: FormData) {
  const team = await requireAdmin();
  const current = String(formData.get("current") ?? "");
  const next = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const hash = await getPasswordHash(team.id);
  if (!hash || !(await verifyPassword(current, hash))) back(SETTINGS, "error", "目前的密碼不正確");
  const error = validatePassword(next) ?? (next === confirm ? null : "兩次輸入的新密碼不一致");
  if (error) back(SETTINGS, "error", error);
  await changePassword(team.id, next);
  // 改密碼會讓其他裝置的登入失效，這台重新簽發。
  await startSession(team.id);
  back(SETTINGS, "ok", "密碼已更新，其他裝置需要重新登入");
}
