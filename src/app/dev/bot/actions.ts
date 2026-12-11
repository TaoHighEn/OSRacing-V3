"use server";

import { randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { handleLineEvent, type LineEvent } from "@/lib/bot/handler";
import { handleSystemEvent } from "@/lib/bot/system-handler";
import { sql } from "@/lib/db";
import { isDryRun, replyMessages, simLog, simRecord } from "@/lib/line";
import { notifyToday } from "@/lib/notify";
import { getSystemChannel, isSystemChannel } from "@/lib/system";
import { getLineChannel, type Team } from "@/lib/teams";

/** 模擬的官方帳號：team（登入的隊伍）、register（系統官方帳號）。 */
export type SimChannel = "team" | "register";

function logKey(team: Team, ch: SimChannel): string {
  return ch === "team" ? team.id : ch;
}

/** 模擬器扮演目前登入隊伍的 Bot。 */
async function guard(): Promise<Team> {
  if (!isDryRun()) throw new Error("模擬器只在 LINE_DRY_RUN=1 時可用");
  return requireAdmin();
}

async function deliver(team: Team, ch: SimChannel, userId: string, event: Omit<LineEvent, "source" | "replyToken">) {
  const replyToken = `sim:${userId}:${randomBytes(4).toString("hex")}`;
  const full = { ...event, replyToken, source: { type: "user", userId } };
  if (isSystemChannel(ch)) {
    const channel = await getSystemChannel(ch);
    await replyMessages(channel, replyToken, await handleSystemEvent(ch, channel, full));
    return;
  }
  const channel = await getLineChannel(team.id);
  await replyMessages(channel, replyToken, await handleLineEvent(team, channel, full));
}

function home(userId: string, ch: SimChannel = "team"): never {
  redirect(`/dev/bot?u=${encodeURIComponent(userId)}&ch=${ch}`);
}

export async function simText(ch: SimChannel, userId: string, formData: FormData) {
  const team = await guard();
  const text = String(formData.get("text") ?? "").trim();
  if (text) {
    simRecord(logKey(team, ch), userId, "user", "text", [{ type: "text", text }]);
    await deliver(team, ch, userId, { type: "message", message: { type: "text", text } });
  }
  home(userId, ch);
}

export async function simPostback(ch: SimChannel, userId: string, data: string, displayText: string | undefined) {
  const team = await guard();
  if (displayText) simRecord(logKey(team, ch), userId, "user", "postback", [{ type: "text", text: displayText }]);
  // 快速回覆按鈕是文字訊息，Flex 按鈕是 postback。
  if (data.includes("=")) await deliver(team, ch, userId, { type: "postback", postback: { data } });
  else await deliver(team, ch, userId, { type: "message", message: { type: "text", text: data } });
  home(userId, ch);
}

export async function simFollow(ch: SimChannel, userId: string, follow: boolean) {
  const team = await guard();
  simRecord(logKey(team, ch), userId, "user", "system", [{ type: "text", text: follow ? "（加入好友）" : "（封鎖 Bot）" }]);
  await deliver(team, ch, userId, { type: follow ? "follow" : "unfollow" });
  home(userId, ch);
}

export async function simClear(ch: SimChannel, userId: string) {
  const team = await guard();
  const key = logKey(team, ch);
  const log = simLog();
  for (let i = log.length - 1; i >= 0; i--) if (log[i].teamId === key && log[i].userId === userId) log.splice(i, 1);
  home(userId, ch);
}

/** 測試用：讓場次立刻截止，用來驗證「已過期」。 */
export async function simExpire(userId: string, eventId: string) {
  const team = await guard();
  await sql`
    UPDATE race_events SET deadline_at = now() - interval '1 second'
    WHERE id = ${eventId} AND team_id = ${team.id} AND closed_at IS NULL`;
  home(userId);
}

/** 測試用：模擬時鐘醒來的通知（今天有比賽、且已到各隊登記開始時間的聯賽）。 */
export async function simDaily(userId: string) {
  const team = await guard();
  const results = await notifyToday(new Date(), team.id);
  console.log("[sim] 每日通知：", results);
  home(userId);
}
