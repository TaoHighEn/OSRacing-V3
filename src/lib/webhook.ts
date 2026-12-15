import { handleLineEvent, type LineEvent } from "./bot/handler";
import { handleSystemEvent } from "./bot/system-handler";
import { ensureDailyClock } from "./clock";
import { sql } from "./db";
import { replyMessages, verifyLineSignature } from "./line";
import { getSystemChannel, type SystemChannelKind } from "./system";
import { getLineChannel, getTeam } from "./teams";

/** 收到某隊伍 Channel 的 Webhook：用該隊伍的 Channel Secret 驗證簽章。 */
export async function handleWebhook(request: Request, teamId: string): Promise<Response> {
  const team = await getTeam(teamId);
  if (!team) return new Response("unknown team", { status: 404 });
  const channel = await getLineChannel(team.id);
  if (!channel.secret) return new Response("not configured", { status: 503 });

  const rawBody = await request.text();
  if (!verifyLineSignature(rawBody, request.headers.get("x-line-signature"), channel.secret)) {
    return new Response("invalid signature", { status: 401 });
  }

  // 停用的隊伍：照常回 200（LINE 不會重送），但不處理也不回覆。
  if (team.disabled_at) return new Response("ok");

  const { events = [] } = JSON.parse(rawBody) as { events?: LineEvent[] };
  for (const event of events) {
    try {
      const messages = await handleLineEvent(team, channel, event);
      if (event.replyToken && messages.length > 0) await replyMessages(channel, event.replyToken, messages);
    } catch (err) {
      // 單一事件失敗不影響其他事件；回 200 避免 LINE 重送造成重複處理。
      console.error(`[line] 隊伍 ${team.id} 事件處理失敗：`, err);
    }
  }
  // LINE 事件也是喚醒系統的機會，時鐘若停擺可在這裡恢復。
  await ensureDailyClock();
  return new Response("ok");
}

/** 系統官方帳號（註冊／管理員）的 Webhook。 */
export async function handleSystemWebhook(request: Request, kind: SystemChannelKind): Promise<Response> {
  const channel = await getSystemChannel(kind);
  if (!channel.secret) return new Response("not configured", { status: 503 });
  const rawBody = await request.text();
  if (!verifyLineSignature(rawBody, request.headers.get("x-line-signature"), channel.secret)) {
    return new Response("invalid signature", { status: 401 });
  }
  const { events = [] } = JSON.parse(rawBody) as { events?: LineEvent[] };
  for (const event of events) {
    try {
      const messages = await handleSystemEvent(kind, channel, event);
      if (event.replyToken && messages.length > 0) await replyMessages(channel, event.replyToken, messages);
    } catch (err) {
      console.error(`[line] ${kind} 事件處理失敗：`, err);
    }
  }
  await ensureDailyClock();
  return new Response("ok");
}

/** 升級前的 Webhook 網址沒有隊伍 ID，視為第一個隊伍。 */
export async function firstTeamId(): Promise<string | null> {
  const [row] = await sql<{ id: string }[]>`SELECT min(id)::text AS id FROM teams`;
  return row?.id ?? null;
}
