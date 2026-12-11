import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { decryptSecret, encryptSecret } from "./secrets";
import type { LineChannel } from "./teams";

// 整個系統共用一個 LINE 官方帳號（register）：
// - 玩家註冊、選主隊（只用回覆，不花訊息額度）
// - 系統管理員以綁定碼登記後，收到新入隊申請的推播（計入這個官方帳號的額度）
// 各隊的官方帳號由各隊在自己的主控台設定，訊息用量各自負擔。
// 設定存在 settings 表，金鑰與各隊一樣加密存放。

export type SystemChannelKind = "register";
export const SYSTEM_CHANNELS: SystemChannelKind[] = ["register"];

export function isSystemChannel(id: string): id is SystemChannelKind {
  return id === "register";
}

async function readSettings(keys: string[]): Promise<Record<string, string>> {
  const rows = await sql<{ key: string; value: string }[]>`SELECT key, value FROM settings WHERE key = ANY(${keys})`;
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

async function writeSetting(key: string, value: string | null): Promise<void> {
  if (value === null) await sql`DELETE FROM settings WHERE key = ${key}`;
  else await sql`INSERT INTO settings (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
}

const k = (kind: SystemChannelKind, name: string) => `line_${kind}_${name}`;

/** 系統官方帳號的 Channel。teamId 填 "register"，預設 Webhook 就是 /api/line/webhook/register。 */
export async function getSystemChannel(kind: SystemChannelKind): Promise<LineChannel> {
  const s = await readSettings([k(kind, "secret"), k(kind, "token"), k(kind, "webhook")]);
  return {
    teamId: kind,
    secret: decryptSecret(s[k(kind, "secret")] ?? null),
    token: decryptSecret(s[k(kind, "token")] ?? null),
    webhookUrl: s[k(kind, "webhook")] ?? null,
  };
}

/** secret / token 空字串表示不變更；webhookUrl 空字串表示改回預設。 */
export async function saveSystemChannel(kind: SystemChannelKind, input: { secret: string; token: string; webhookUrl: string }) {
  if (input.secret) await writeSetting(k(kind, "secret"), encryptSecret(input.secret));
  if (input.token) await writeSetting(k(kind, "token"), encryptSecret(input.token));
  await writeSetting(k(kind, "webhook"), input.webhookUrl || null);
}

export async function clearSystemChannel(kind: SystemChannelKind) {
  for (const name of ["secret", "token", "basic_id"]) await writeSetting(k(kind, name), null);
}

/** 官方帳號的 LINE ID（@xxx），用來產生加好友連結。儲存 Token 時順便記下，避免每次都呼叫 LINE。 */
export async function getBasicId(kind: SystemChannelKind): Promise<string | null> {
  return (await readSettings([k(kind, "basic_id")]))[k(kind, "basic_id")] ?? null;
}

export function setBasicId(kind: SystemChannelKind, basicId: string | null) {
  return writeSetting(k(kind, "basic_id"), basicId);
}

export function addFriendUrl(basicId: string): string {
  return `https://line.me/R/ti/p/${encodeURIComponent(basicId)}`;
}

/** 打開與官方帳號的聊天室，並帶入預先填好的文字（使用者按送出即可）。 */
export function prefilledMessageUrl(basicId: string, text: string): string {
  return `https://line.me/R/oaMessage/${encodeURIComponent(basicId)}/?${encodeURIComponent(text)}`;
}

// ---- 管理員綁定碼 -------------------------------------------------------------

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomCode(length = 6): string {
  const bytes = randomBytes(length);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

/** 管理員綁定碼：在系統官方帳號傳「綁定 <碼>」就會登記為系統管理員。 */
export async function getAdminBindCode(): Promise<string> {
  const existing = (await readSettings(["admin_bind_code"])).admin_bind_code;
  if (existing) return existing;
  const code = randomCode(8);
  await writeSetting("admin_bind_code", code);
  return code;
}

export async function rotateAdminBindCode(): Promise<string> {
  const code = randomCode(8);
  await writeSetting("admin_bind_code", code);
  return code;
}

export type SystemAdmin = { line_user_id: string; line_display_name: string; line_followed: boolean; created_at: Date };

export function listSystemAdmins() {
  return sql<SystemAdmin[]>`SELECT line_user_id, line_display_name, line_followed, created_at FROM system_admins ORDER BY created_at`;
}

// ---- 系統管理員登入 -------------------------------------------------------------
// 帳號密碼放在環境變數 SYSTEM_ADMIN_LOGIN（預設 admin）與 SYSTEM_ADMIN_PASSWORD；未設定密碼時系統管理頁關閉。

const COOKIE = "osracing_system";
const MAX_AGE_SECONDS = 60 * 60 * 12;

function systemLogin(): string {
  return (process.env.SYSTEM_ADMIN_LOGIN || "admin").trim().toLowerCase();
}

export function systemConsoleEnabled(): boolean {
  return Boolean(process.env.SYSTEM_ADMIN_PASSWORD);
}

// 簽章金鑰由密碼衍生：改密碼就會讓所有系統管理登入失效。
function sign(payload: string): string {
  const key = createHash("sha256").update(`system-session:${systemLogin()}:${process.env.SYSTEM_ADMIN_PASSWORD}`).digest();
  return createHmac("sha256", key).update(payload).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
}

export async function systemLogIn(login: string, password: string): Promise<boolean> {
  if (!systemConsoleEnabled()) return false;
  const ok = safeEqual(login.trim().toLowerCase(), systemLogin()) && safeEqual(password, process.env.SYSTEM_ADMIN_PASSWORD!);
  if (!ok) return false;
  const payload = `sys.${Date.now() + MAX_AGE_SECONDS * 1000}`;
  (await cookies()).set(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    // 登入頁在 /admin_login、管理頁在 /system，cookie 要兩邊都讀得到。
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
  return true;
}

export async function systemLogOut(): Promise<void> {
  const jar = await cookies();
  jar.set(COOKIE, "", { path: "/", maxAge: 0 });
  jar.set(COOKIE, "", { path: "/system", maxAge: 0 }); // 舊版的 cookie 路徑
}

export async function isSystemAdmin(): Promise<boolean> {
  if (!systemConsoleEnabled()) return false;
  const value = (await cookies()).get(COOKIE)?.value;
  const [tag, expires, signature] = value?.split(".") ?? [];
  if (tag !== "sys" || !expires || !signature || Number(expires) <= Date.now()) return false;
  return safeEqual(signature, sign(`${tag}.${expires}`));
}

/** 每個系統管理頁與 Server Action 都要呼叫。 */
export async function requireSystemAdmin(): Promise<void> {
  if (!(await isSystemAdmin())) redirect("/admin_login");
}
