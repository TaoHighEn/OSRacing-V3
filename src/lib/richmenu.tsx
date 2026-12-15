// LINE 圖文選單：常駐在聊天室下方的四個按鈕。
//
// 三種選單：
// - team：各隊自己的官方帳號，設為預設選單，該官方帳號的所有好友（綁在這一隊的選手）都會看到。
// - player：系統官方帳號的預設選單（註冊、選擇主隊…）。
// - admin：系統官方帳號上，只連結給已綁定的系統管理員。
//
// 自動套用：記錄套用時的簽章（選單設計版本＋Token）。Token 換了（例如換了新的官方帳號）或選單設計改版時，
// 下一次收到該官方帳號的訊息、儲存 LINE 設定、或每天的例行時鐘，就會自動重新套用，不需要手動按按鈕。
import { createHash } from "node:crypto";
import { ImageResponse } from "next/og";
import { DART, dartboardDataUri } from "./dartboard";
import { getSetting, setSetting, sql } from "./db";
import { isDryRun } from "./line";
import { getSystemChannel } from "./system";
import { getLineChannel, getTeam, getTeamSetting, setTeamSetting, type LineChannel } from "./teams";

export const RICH_MENU_SIZE = { width: 2500, height: 843 };

/** 選單設計版本。修改按鈕或圖片時加一，所有官方帳號會自動換新。 */
const MENU_VERSION = "3";

type Icon = "target" | "list" | "users" | "user" | "edit" | "flag" | "help" | "inbox" | "home";
export type MenuItem = { icon: Icon; label: string; caption: string; text: string };
export type MenuKind = "team" | "player" | "admin";

/** 按鈕送出的是文字指令，與手動輸入相同。 */
export const MENUS: Record<MenuKind, readonly MenuItem[]> = {
  team: [
    { icon: "target", label: "本週場次", caption: "回覆參加", text: "場次" },
    { icon: "list", label: "聯賽", caption: "申請加入", text: "聯賽" },
    { icon: "users", label: "成員介紹", caption: "選手與戰績", text: "成員" },
    { icon: "user", label: "我的資料", caption: "姓名・綽號", text: "我的資料" },
  ],
  player: [
    { icon: "edit", label: "註冊", caption: "姓名・綽號", text: "註冊" },
    { icon: "flag", label: "選擇主隊", caption: "隊伍清單", text: "選擇主隊" },
    { icon: "user", label: "我的狀態", caption: "申請・綁定", text: "我的狀態" },
    { icon: "help", label: "說明", caption: "使用方式", text: "說明" },
  ],
  admin: [
    { icon: "inbox", label: "待確認申請", caption: "入隊申請", text: "待確認申請" },
    { icon: "home", label: "隊伍狀況", caption: "各隊成員", text: "隊伍狀況" },
    { icon: "flag", label: "選擇主隊", caption: "隊伍清單", text: "選擇主隊" },
    { icon: "user", label: "我的狀態", caption: "申請・綁定", text: "我的狀態" },
  ],
};

/** 舊名稱：隊伍官方帳號的按鈕。 */
export const RICH_MENU_ITEMS = MENUS.team;

const ICON_PATHS: Record<Exclude<Icon, "target">, string> = {
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
};

function iconUri(icon: Icon): string {
  if (icon === "target") return dartboardDataUri({ size: 200, dart: true });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 24 24" fill="none" stroke="${DART.cream}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[icon]}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

/** 只下載圖片上用到的中文字（Google Fonts 子集），避免整套字型。 */
async function loadFont(text: string): Promise<ArrayBuffer> {
  const css = await fetch(
    `https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@700&text=${encodeURIComponent(text)}`,
    { signal: AbortSignal.timeout(10_000) },
  ).then((r) => r.text());
  const url = css.match(/src: url\((.+?)\) format\('(?:opentype|truetype)'\)/)?.[1];
  if (!url) throw new Error("無法取得中文字型");
  return fetch(url, { signal: AbortSignal.timeout(10_000) }).then((r) => r.arrayBuffer());
}

export async function renderRichMenuImage(kind: MenuKind = "team"): Promise<ImageResponse> {
  const items = MENUS[kind];
  const font = await loadFont(items.map((i) => i.label + i.caption).join(""));
  const accent = kind === "admin" ? ["#B45309", "#7C2D12"] : [DART.red, DART.green];
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          background:
            kind === "team"
              ? "linear-gradient(135deg, #0d1410 0%, #13231a 60%, #2a0a12 100%)"
              : kind === "player"
                ? "linear-gradient(135deg, #0b1220 0%, #13233a 60%, #2a0a12 100%)"
                : "linear-gradient(135deg, #1a1208 0%, #2a1a0a 60%, #2a0a12 100%)",
          fontFamily: "NotoSansTC",
        }}
      >
        {items.map((item, i) => (
          <div
            key={item.text}
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              borderLeft: i === 0 ? "none" : "4px solid rgba(242,230,201,0.12)",
              borderBottom: `14px solid ${accent[i % 2]}`,
            }}
          >
            <div
              style={{
                width: 260,
                height: 260,
                borderRadius: 130,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: item.icon === "target" ? "transparent" : "rgba(242,230,201,0.08)",
                border: item.icon === "target" ? "none" : "6px solid rgba(242,230,201,0.25)",
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={iconUri(item.icon)} width={item.icon === "target" ? 260 : 150} height={item.icon === "target" ? 260 : 150} alt="" />
            </div>
            <div style={{ marginTop: 44, fontSize: 104, color: DART.cream, fontWeight: 700 }}>{item.label}</div>
            <div style={{ marginTop: 6, fontSize: 56, color: "rgba(242,230,201,0.55)" }}>{item.caption}</div>
          </div>
        ))}
      </div>
    ),
    { ...RICH_MENU_SIZE, fonts: [{ name: "NotoSansTC", data: font, weight: 700, style: "normal" }] },
  );
}

function richMenuBody(kind: MenuKind, name: string) {
  const items = MENUS[kind];
  const w = RICH_MENU_SIZE.width / items.length;
  return {
    size: RICH_MENU_SIZE,
    selected: true,
    name: name.slice(0, 300),
    chatBarText: kind === "admin" ? "🛠 管理選單" : "🎯 選單",
    areas: items.map((item, i) => ({
      bounds: { x: Math.round(i * w), y: 0, width: Math.round(w), height: RICH_MENU_SIZE.height },
      action: { type: "message", label: item.label, text: item.text },
    })),
  };
}

async function lineFetch(channel: LineChannel, url: string, init: RequestInit): Promise<Response> {
  const token = channel.token;
  if (!token) throw new Error("尚未設定 LINE Channel Access Token");
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...init.headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`LINE API ${res.status}: ${await res.text()}`);
  return res;
}

/** 建立一個圖文選單並上傳圖片。asDefault 時設為所有好友的預設選單。 */
async function createMenu(channel: LineChannel, kind: MenuKind, name: string, asDefault: boolean): Promise<string> {
  if (isDryRun()) return `dry-run-${kind}`;
  const image = await (await renderRichMenuImage(kind)).arrayBuffer();
  const { richMenuId } = (await (
    await lineFetch(channel, "https://api.line.me/v2/bot/richmenu", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(richMenuBody(kind, name)),
    })
  ).json()) as { richMenuId: string };
  await lineFetch(channel, `https://api-data.line.me/v2/bot/richmenu/${richMenuId}/content`, {
    method: "POST",
    headers: { "Content-Type": "image/png" },
    body: image,
  });
  if (asDefault) await lineFetch(channel, `https://api.line.me/v2/bot/user/all/richmenu/${richMenuId}`, { method: "POST" });
  return richMenuId;
}

async function deleteMenu(channel: LineChannel, id: string | null | undefined): Promise<void> {
  if (!id || id.startsWith("dry-run") || isDryRun()) return;
  // 換了官方帳號時舊選單屬於舊帳號，刪除會失敗，忽略即可。
  await lineFetch(channel, `https://api.line.me/v2/bot/richmenu/${id}`, { method: "DELETE" }).catch(() => undefined);
}

function signature(kind: string, token: string): string {
  return createHash("sha256").update(`${MENU_VERSION}|${kind}|${token}|${JSON.stringify(kind === "system" ? [MENUS.player, MENUS.admin] : MENUS.team)}`).digest("hex").slice(0, 24);
}

/** 失敗後隔多久才再自動重試，避免每則訊息都打一次 LINE API。 */
const RETRY_MS = 30 * 60_000;

type MenuState = { id?: string; adminId?: string; sig?: string; appliedAt?: string; failedSig?: string; failedAt?: string; error?: string };

export type EnsureResult = { status: "applied" | "unchanged" | "skipped" | "failed"; error?: string };

function shouldSkip(state: MenuState, sig: string, force: boolean): EnsureResult | null {
  if (force) return null;
  if (state.sig === sig && state.id) return { status: "unchanged" };
  if (state.failedSig === sig && state.failedAt && Date.now() - Date.parse(state.failedAt) < RETRY_MS) {
    return { status: "skipped", error: state.error };
  }
  return null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---- 隊伍官方帳號 ----

const TEAM_KEY = "line_rich_menu";
const LEGACY_TEAM_KEY = "line_rich_menu_id";

async function readTeamState(teamId: string): Promise<MenuState> {
  const raw = await getTeamSetting(teamId, TEAM_KEY);
  if (raw) return JSON.parse(raw) as MenuState;
  const legacy = await getTeamSetting(teamId, LEGACY_TEAM_KEY);
  return legacy ? { id: legacy } : {};
}

/**
 * 確保隊伍官方帳號套用了目前版本的圖文選單（設為預設，所有好友都會看到）。
 * 已是最新就不動；force 時一律重新建立。
 */
export async function ensureTeamRichMenu(teamId: string, force = false): Promise<EnsureResult> {
  const team = await getTeam(teamId);
  if (!team) return { status: "skipped", error: "找不到隊伍" };
  const channel = await getLineChannel(team.id);
  if (!channel.token) return { status: "skipped", error: "尚未設定 Channel Access Token" };
  const state = await readTeamState(team.id);
  const sig = signature("team", channel.token);
  const skip = shouldSkip(state, sig, force);
  if (skip) return skip;
  try {
    const id = await createMenu(channel, "team", `${team.name} 飛鏢聯賽`, true);
    if (state.id !== id) await deleteMenu(channel, state.id);
    await setTeamSetting(team.id, TEAM_KEY, JSON.stringify({ id, sig, appliedAt: new Date().toISOString() } satisfies MenuState));
    await setTeamSetting(team.id, LEGACY_TEAM_KEY, id);
    return { status: "applied" };
  } catch (err) {
    const error = errorText(err);
    await setTeamSetting(team.id, TEAM_KEY, JSON.stringify({ ...state, failedSig: sig, failedAt: new Date().toISOString(), error } satisfies MenuState));
    console.error(`[richmenu] 隊伍 ${team.id} 套用失敗：`, error);
    return { status: "failed", error };
  }
}

/** 舊介面：系統管理頁的「重新套用」按鈕。 */
export async function applyRichMenu(channel: LineChannel): Promise<void> {
  const result = await ensureTeamRichMenu(channel.teamId, true);
  if (result.status === "failed" || result.status === "skipped") throw new Error(result.error ?? "套用失敗");
}

export type MenuStatus = { applied: boolean; current: boolean; appliedAt: string | null; error: string | null };

function statusOf(state: MenuState, sig: string | null): MenuStatus {
  return {
    applied: Boolean(state.id),
    current: Boolean(state.id && sig && state.sig === sig),
    appliedAt: state.appliedAt ?? null,
    error: state.failedSig && state.failedSig === sig ? (state.error ?? null) : null,
  };
}

export async function teamRichMenuStatus(teamId: string): Promise<MenuStatus> {
  const channel = await getLineChannel(teamId);
  return statusOf(await readTeamState(teamId), channel.token ? signature("team", channel.token) : null);
}

/** 舊介面。 */
export async function currentRichMenuId(teamId: string): Promise<string | null> {
  return (await readTeamState(teamId)).id ?? null;
}

// ---- 系統官方帳號 ----

const SYSTEM_KEY = "system_rich_menu";

async function readSystemState(): Promise<MenuState> {
  const raw = await getSetting(SYSTEM_KEY);
  return raw ? (JSON.parse(raw) as MenuState) : {};
}

async function linkAdminMenu(channel: LineChannel, adminMenuId: string, userId: string): Promise<void> {
  if (isDryRun() || adminMenuId.startsWith("dry-run")) return;
  await lineFetch(channel, `https://api.line.me/v2/bot/user/${userId}/richmenu/${adminMenuId}`, { method: "POST" });
}

/** 系統官方帳號：玩家選單設為預設，管理員選單連結給每一位系統管理員。 */
export async function ensureSystemRichMenu(force = false): Promise<EnsureResult> {
  const channel = await getSystemChannel("register");
  if (!channel.token) return { status: "skipped", error: "系統官方帳號尚未設定" };
  const state = await readSystemState();
  const sig = signature("system", channel.token);
  const skip = shouldSkip(state, sig, force);
  if (skip) return skip;
  try {
    const id = await createMenu(channel, "player", "飛鏢聯賽・玩家", true);
    const adminId = await createMenu(channel, "admin", "飛鏢聯賽・系統管理員", false);
    const admins = await sql<{ line_user_id: string }[]>`SELECT line_user_id FROM system_admins`;
    for (const admin of admins) await linkAdminMenu(channel, adminId, admin.line_user_id).catch(() => undefined);
    if (state.id !== id) await deleteMenu(channel, state.id);
    if (state.adminId !== adminId) await deleteMenu(channel, state.adminId);
    await setSetting(SYSTEM_KEY, JSON.stringify({ id, adminId, sig, appliedAt: new Date().toISOString() } satisfies MenuState));
    return { status: "applied" };
  } catch (err) {
    const error = errorText(err);
    await setSetting(SYSTEM_KEY, JSON.stringify({ ...state, failedSig: sig, failedAt: new Date().toISOString(), error } satisfies MenuState));
    console.error("[richmenu] 系統官方帳號套用失敗：", error);
    return { status: "failed", error };
  }
}

export async function systemRichMenuStatus(): Promise<MenuStatus> {
  const channel = await getSystemChannel("register");
  return statusOf(await readSystemState(), channel.token ? signature("system", channel.token) : null);
}

/** 新的系統管理員綁定後，改顯示管理員選單。 */
export async function showAdminMenu(userId: string): Promise<void> {
  try {
    await ensureSystemRichMenu();
    const state = await readSystemState();
    if (!state.adminId) return;
    await linkAdminMenu(await getSystemChannel("register"), state.adminId, userId);
  } catch (err) {
    console.error("[richmenu] 管理員選單連結失敗：", errorText(err));
  }
}

/** 移除系統管理員後，改回預設的玩家選單。 */
export async function hideAdminMenu(userId: string): Promise<void> {
  if (isDryRun()) return;
  const channel = await getSystemChannel("register");
  if (!channel.token) return;
  await lineFetch(channel, `https://api.line.me/v2/bot/user/${userId}/richmenu`, { method: "DELETE" }).catch(() => undefined);
}

/** 每天例行檢查：所有已設定 LINE 的隊伍與系統官方帳號。 */
export async function ensureAllRichMenus(): Promise<void> {
  const teams = await sql<{ id: string }[]>`SELECT id FROM teams WHERE disabled_at IS NULL ORDER BY id`;
  for (const team of teams) await ensureTeamRichMenu(team.id).catch((err) => console.error("[richmenu]", errorText(err)));
  await ensureSystemRichMenu().catch((err) => console.error("[richmenu]", errorText(err)));
}
