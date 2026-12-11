import { createHmac, timingSafeEqual } from "node:crypto";

/** LINE 訊息物件（text / flex）。內容由 bot/messages.ts 組出。 */
export type LineMessage = Record<string, unknown>;

const API = "https://api.line.me/v2/bot";

export function verifyLineSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(signature, "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// ---- 本機模擬模式 ----------------------------------------------------------
// LINE_DRY_RUN=1 時不呼叫 LINE，改存到記憶體，給 /dev/bot 模擬器顯示。正式環境不可設定。

export type SimEntry = { id: number; teamId: string; userId: string; from: "user" | "bot"; kind: string; messages: LineMessage[]; at: Date };

declare global {
  var __lineSim: { seq: number; log: SimEntry[] } | undefined;
}

export function isDryRun(): boolean {
  return process.env.LINE_DRY_RUN === "1";
}

export function simLog(): SimEntry[] {
  globalThis.__lineSim ??= { seq: 0, log: [] };
  return globalThis.__lineSim.log;
}

export function simRecord(teamId: string, userId: string, from: "user" | "bot", kind: string, messages: LineMessage[]): void {
  globalThis.__lineSim ??= { seq: 0, log: [] };
  const sim = globalThis.__lineSim;
  sim.log.push({ id: ++sim.seq, teamId, userId, from, kind, messages, at: new Date() });
  if (sim.log.length > 500) sim.log.splice(0, sim.log.length - 500);
}

// ---- API -----------------------------------------------------------------
// 每個隊伍各有一個 LINE Channel，所有呼叫都要帶上該隊伍的 Channel。

import type { LineChannel } from "./teams";
export type { LineChannel };

function token(channel: LineChannel): string {
  if (!channel.token) throw new Error("尚未設定 LINE Channel Access Token（請到「LINE 設定」輸入）");
  return channel.token;
}

async function call<T = unknown>(channel: LineChannel, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: { Authorization: `Bearer ${token(channel)}`, "Content-Type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`LINE API ${res.status}: ${await res.text()}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

/** 回覆使用者剛傳來的事件，不計入每月訊息額度。 */
export async function replyMessages(channel: LineChannel, replyToken: string, messages: LineMessage[]): Promise<void> {
  if (messages.length === 0) return;
  if (isDryRun()) {
    // 模擬器的 replyToken 為 sim:<userId>:<亂數>
    simRecord(channel.teamId, replyToken.split(":")[1] ?? "?", "bot", "reply", messages.slice(0, 5));
    return;
  }
  await call(channel, "/message/reply", { body: { replyToken, messages: messages.slice(0, 5) } });
}

/** 主動推播給單一使用者，計入每月訊息額度。 */
export async function pushMessages(channel: LineChannel, to: string, messages: LineMessage[]): Promise<void> {
  if (isDryRun()) {
    simRecord(channel.teamId, to, "bot", "push", messages);
    return;
  }
  await call(channel, "/message/push", { body: { to, messages } });
}

/** 同一則訊息推播給多位使用者（每次最多 500 人），每位收件者計一則額度。 */
export async function multicast(channel: LineChannel, to: string[], messages: LineMessage[]): Promise<void> {
  for (let i = 0; i < to.length; i += 500) {
    const chunk = to.slice(i, i + 500);
    if (isDryRun()) {
      for (const userId of chunk) simRecord(channel.teamId, userId, "bot", "multicast", messages);
      continue;
    }
    await call(channel, "/message/multicast", { body: { to: chunk, messages } });
  }
}

export async function fetchProfile(channel: LineChannel, userId: string): Promise<{ displayName: string } | null> {
  if (isDryRun()) return null;
  try {
    return await call<{ displayName: string }>(channel, `/profile/${encodeURIComponent(userId)}`);
  } catch {
    return null;
  }
}

export type BotInfo = { displayName: string; basicId: string; premiumId?: string; pictureUrl?: string };

export function fetchBotInfo(channel: LineChannel): Promise<BotInfo> {
  return call<BotInfo>(channel, "/info");
}

/** 本月訊息額度與用量。limit 為 null 表示無上限。 */
export async function fetchQuota(channel: LineChannel): Promise<{ limit: number | null; used: number }> {
  const [quota, usage] = await Promise.all([
    call<{ type: "none" | "limited"; value?: number }>(channel, "/message/quota"),
    call<{ totalUsage: number }>(channel, "/message/quota/consumption"),
  ]);
  return { limit: quota.type === "limited" ? (quota.value ?? 0) : null, used: usage.totalUsage };
}

// ---- Webhook ---------------------------------------------------------------

export function getWebhook(channel: LineChannel): Promise<{ endpoint: string; active: boolean }> {
  return call(channel, "/channel/webhook/endpoint");
}

/** 請 LINE 對 Webhook 網址送一個測試請求，回傳結果（用來診斷收不到訊息）。 */
export function testWebhook(channel: LineChannel, endpoint: string): Promise<{ success: boolean; statusCode: number; reason: string; detail: string }> {
  return call(channel, "/channel/webhook/test", { method: "POST", body: { endpoint } });
}

export async function setWebhook(channel: LineChannel, endpoint: string): Promise<void> {
  await call(channel, "/channel/webhook/endpoint", { method: "PUT", body: { endpoint } });
}
