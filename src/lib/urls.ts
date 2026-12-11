import type { LineChannel } from "./teams";

export function appUrl(): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return host ? `https://${host}` : `http://localhost:${process.env.PORT ?? 3000}`;
}

/** 唯讀的參加人員清單：登記中顯示即時名單，截止後顯示封存的快照。 */
export function rosterUrl(token: string): string {
  return `${appUrl()}/roster/${token}`;
}

/** 隊伍專屬的 Webhook 網址：LINE 以網址區分是哪一隊的 Channel。 */
export function defaultWebhookUrl(teamId: string): string {
  return `${appUrl()}/api/line/webhook/${teamId}`;
}

export function webhookUrlFor(channel: Pick<LineChannel, "teamId" | "webhookUrl">): string {
  return channel.webhookUrl || defaultWebhookUrl(channel.teamId);
}

/** 系統操作手冊（HackMD 公開文件）。 */
export const MANUAL_URL = "https://hackmd.io/@GT7O28x4SXKBO0CIOVu9hw/HJdDlSteXx";
