import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getPasswordHash, getTeam, verifyLogin, type Team } from "./teams";

const COOKIE = "osracing_session";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

// 簽章金鑰由隊伍的密碼雜湊衍生：改密碼會讓該隊所有既有登入失效。
function sign(payload: string, passwordHash: string): string {
  const key = createHash("sha256").update(`session:${passwordHash}`).digest();
  return createHmac("sha256", key).update(payload).digest("base64url");
}

/** <隊伍 ID>.<到期毫秒>.<簽章> */
export function createSessionValue(teamId: string, passwordHash: string, now: number = Date.now()): string {
  const payload = `${teamId}.${now + MAX_AGE_SECONDS * 1000}`;
  return `${payload}.${sign(payload, passwordHash)}`;
}

export function parseSessionTeam(value: string | undefined): string | null {
  const teamId = value?.split(".")[0];
  return teamId && /^\d+$/.test(teamId) ? teamId : null;
}

export function isValidSession(value: string | undefined, passwordHash: string, now: number = Date.now()): boolean {
  if (!value) return false;
  const [teamId, expires, signature] = value.split(".");
  if (!teamId || !expires || !signature || Number(expires) <= now) return false;
  const a = Buffer.from(signature);
  const b = Buffer.from(sign(`${teamId}.${expires}`, passwordHash));
  return a.length === b.length && timingSafeEqual(a, b);
}

async function setSession(teamId: string, passwordHash: string): Promise<void> {
  (await cookies()).set(COOKIE, createSessionValue(teamId, passwordHash), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function logIn(login: string, password: string): Promise<"ok" | "invalid" | "disabled"> {
  const team = await verifyLogin(login, password);
  if (!team) return "invalid";
  if (team.disabled_at) return "disabled";
  await setSession(team.id, team.password_hash);
  return "ok";
}

/** 註冊或改密碼之後重新簽發登入。 */
export async function startSession(teamId: string): Promise<void> {
  const hash = await getPasswordHash(teamId);
  if (hash) await setSession(teamId, hash);
}

export async function logOut(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

/** 目前登入的隊伍；未登入或隊伍已停用回傳 null。 */
export async function currentTeam(): Promise<Team | null> {
  const value = (await cookies()).get(COOKIE)?.value;
  const teamId = parseSessionTeam(value);
  if (!teamId) return null;
  const hash = await getPasswordHash(teamId);
  if (!hash || !isValidSession(value, hash)) return null;
  const team = await getTeam(teamId);
  return team?.disabled_at ? null : team;
}

/**
 * 每個後台頁面與 Server Action 都要呼叫，並用回傳的隊伍限定所有查詢：
 * 共用 layout 在換頁時不會重新執行，不能只靠它把關。
 */
export async function requireAdmin(): Promise<Team> {
  const team = await currentTeam();
  if (!team) redirect("/");
  return team;
}
