import { send as queueSend } from "@vercel/queue";
import { sweepOverdue } from "./close";
import { addDays, dailySendInstant, taipeiNow } from "./dates";
import { getSetting, setSetting, sql } from "./db";
import { notifyToday, type NotifyResult } from "./notify";
import { ensureAllRichMenus } from "./richmenu";
import { appUrl } from "./urls";

export const DAILY_NOTIFY_TOPIC = "daily-notify";

const STATE_KEY = "daily_clock";

/**
 * 目前由哪個部署負責時鐘，以及下一次要醒來的時間點。
 * 各隊參加聯賽時可自訂登記開始時間，所以時鐘在「下一個有隊伍要發通知的時間」醒來；
 * 另外每天 10:00 至少醒一次，順便封存逾時的場次。
 */
type ClockState = { deployment: string; nextAt?: string };

async function readClockState(): Promise<ClockState | null> {
  const value = await getSetting(STATE_KEY);
  return value ? (JSON.parse(value) as ClockState) : null;
}

/** 只有正式環境的部署能持有時鐘，Preview 不可以發訊息。 */
function currentDeployment(): string | null {
  return process.env.VERCEL_ENV === "production" ? (process.env.VERCEL_DEPLOYMENT_ID ?? null) : null;
}

/** 開賽中聯賽的賽程裡，還沒到的登記通知時間。onlyReachable：只算有成員收得到通知的。 */
async function upcomingNotices(now: Date, teamId?: string, onlyReachable = false): Promise<{ name: string; at: Date }[]> {
  const rows = await sql<{ name: string; notify_time: string; match_date: string }[]>`
    SELECT r.name, r.notify_time, d.match_date::text AS match_date
    FROM races r
    JOIN teams t ON t.id = r.team_id AND t.disabled_at IS NULL
    JOIN leagues l ON l.id = r.league_id AND l.status = 'active'
    JOIN league_rounds d ON d.league_id = l.id
    JOIN league_matches m ON m.round_id = d.id AND r.team_id IN (m.home_team_id, m.away_team_id)
    WHERE r.active AND d.match_date >= ${taipeiNow(now).date}
      AND (${teamId ?? null}::bigint IS NULL OR r.team_id = ${teamId ?? null})
      AND (${!onlyReachable} OR EXISTS (
        SELECT 1 FROM race_players rp JOIN players p ON p.id = rp.player_id
        WHERE rp.race_id = r.id AND p.line_user_id IS NOT NULL AND p.line_followed))`;
  return rows.map((r) => ({ name: r.name, at: dailySendInstant(r.match_date, r.notify_time) })).filter((r) => r.at > now);
}

/** 下一次要醒來的時間：最近一個要發通知的時間點，最晚是下一個 10:00。 */
export async function nextWakeAt(now: Date = new Date()): Promise<Date> {
  const today = taipeiNow(now).date;
  const heartbeat = dailySendInstant(today) > now ? dailySendInstant(today) : dailySendInstant(addDays(today, 1));
  let next = heartbeat;
  for (const { at } of await upcomingNotices(now)) if (at < next) next = at;
  return next;
}

/** 對時：確保下一次醒來已由目前的部署排定。回傳時鐘是否曾經停擺（錯過了應該醒來的時間）。 */
async function setClock(now: Date): Promise<boolean> {
  const deployment = currentDeployment();
  if (!deployment) return false;

  const state = await readClockState();
  const at = await nextWakeAt(now);
  if (state?.deployment === deployment && state.nextAt === at.toISOString()) return false;

  const delaySeconds = Math.max(Math.ceil((at.getTime() - now.getTime()) / 1000), 0);
  await queueSend(
    DAILY_NOTIFY_TOPIC,
    { at: at.toISOString() },
    // 鍵值含部署 ID：接手的新部署不可以被舊部署已排的同一時間去重掉。
    { delaySeconds, retentionSeconds: delaySeconds + 6 * 3600, idempotencyKey: `wake-${deployment}-${at.toISOString()}` },
  );
  await setSetting(STATE_KEY, JSON.stringify({ deployment, nextAt: at.toISOString() } satisfies ClockState));

  return Boolean(state?.nextAt && new Date(state.nextAt).getTime() < now.getTime() - 60_000);
}

/**
 * 順手對時：系統被任何事件喚醒（LINE 訊息、開啟名單頁或後台、修改登記時間）時呼叫。
 * 時鐘若曾停擺會在這裡恢復，並補發今天該發而漏掉的通知；已發送的場次不會再發。
 */
export async function ensureDailyClock(now: Date = new Date()): Promise<void> {
  try {
    const missed = await setClock(now);
    if (missed) await notifyToday(now);
  } catch (err) {
    console.error("[clock] 對時失敗：", err);
  }
}

/**
 * 醒來的工作，一律由目前的正式版本執行。先排定下一次，再發送，發送失敗也不會讓時鐘停擺。
 * 接手也發生在這裡，所以部署新版本後不需要任何人為操作。
 */
export async function runDailyWork(now: Date = new Date()): Promise<NotifyResult[]> {
  await setClock(now);
  await sweepOverdue(now);
  const results = await notifyToday(now);
  // 例行檢查各官方帳號的圖文選單（選單改版後自動換新）。失敗不影響通知。
  await ensureAllRichMenus().catch((err) => console.error("[clock] 圖文選單檢查失敗：", err));
  return results;
}

/**
 * 佇列訊息綁定發送它的部署，醒來的可能是舊版本，所以這裡不直接做事，
 * 而是呼叫正式網域，讓最新版本處理。呼叫失敗就丟出例外，由佇列重試。
 */
export async function forwardWakeToProduction(): Promise<void> {
  const res = await fetch(`${appUrl()}/api/clock/run`, {
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`時鐘工作失敗 ${res.status}：${await res.text()}`);
}

/** 這個隊伍下一次真的會自動發送的時間與聯賽。依賽程、登記開始時間與已註冊 LINE 的成員計算。 */
export async function nextAutoSend(teamId: string, now: Date = new Date()): Promise<{ date: string; time: string; races: string[] } | null> {
  const notices = await upcomingNotices(now, teamId, true);
  if (notices.length === 0) return null;
  const first = Math.min(...notices.map((n) => n.at.getTime()));
  const { date, time } = taipeiNow(new Date(first));
  return { date, time, races: notices.filter((n) => n.at.getTime() === first).map((n) => n.name) };
}
