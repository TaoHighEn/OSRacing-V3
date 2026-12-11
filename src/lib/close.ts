import { send as queueSend } from "@vercel/queue";
import { sql, type Roster, type RosterMember } from "./db";

export const CLOSE_TOPIC = "event-close";

const MAX_QUEUE_SECONDS = 7 * 24 * 60 * 60;

/**
 * 排定在截止時間封存場次。佇列只是為了準時，排定失敗不影響主流程：
 * 每日排程、開啟頁面與成員按下按鈕時都會補關逾期場次。
 */
export async function scheduleClose(eventId: string, deadline: Date, now: Date = new Date()): Promise<void> {
  const seconds = Math.ceil((deadline.getTime() - now.getTime()) / 1000);
  // 超過佇列上限時先排到上限，收到訊息發現還沒到再排一次。
  const delaySeconds = Math.min(Math.max(seconds, 0), MAX_QUEUE_SECONDS - 3600);
  if (process.env.LINE_DRY_RUN === "1") return; // 本機模擬沒有佇列，靠補關處理。
  try {
    await queueSend(
      CLOSE_TOPIC,
      { eventId },
      { delaySeconds, retentionSeconds: Math.min(delaySeconds + 6 * 3600, MAX_QUEUE_SECONDS) },
    );
  } catch (err) {
    console.error(`[close] 無法排定場次 ${eventId} 的截止：`, err);
  }
}

/**
 * 封存名單。在交易中鎖定場次，與登記互斥，確保快照之後不會再有寫入。
 * 可重複呼叫（佇列至少投遞一次），已封存的不會再動。
 */
export async function closeEvent(eventId: string, now: Date = new Date()): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [event] = await tx<{ race_id: string | null; closed_at: Date | null; deadline_at: Date }[]>`
      SELECT race_id, closed_at, deadline_at FROM race_events WHERE id = ${eventId} FOR UPDATE`;
    if (!event || event.closed_at || event.deadline_at > now) return false;

    const [race] = await tx<{ name: string; note: string }[]>`
      SELECT name, note FROM races WHERE id = ${event.race_id}`;
    // 以 player id 記錄；label 只是成員被刪除後的備用顯示。
    const members = await tx<RosterMember[]>`
      SELECT p.id, player_label(p.name, p.nickname) AS label, en.status
      FROM race_players rp
      JOIN players p ON p.id = rp.player_id
      LEFT JOIN entries en ON en.event_id = ${eventId} AND en.player_id = p.id
      WHERE rp.race_id = ${event.race_id}
      ORDER BY en.updated_at NULLS LAST, p.id`;

    const roster: Roster = {
      race_name: race?.name ?? "",
      note: race?.note ?? "",
      members: members.map((m) => ({ id: String(m.id), label: m.label, status: m.status })),
    };
    await tx`
      UPDATE race_events SET closed_at = ${now}, roster = ${tx.json(roster)}
      WHERE id = ${eventId}`;
    return true;
  });
}

/** 佇列訊息處理：還沒到截止時間（截止時間被延後）就重新排定。 */
export async function handleCloseMessage(eventId: string, now: Date = new Date()): Promise<void> {
  const [event] = await sql<{ closed_at: Date | null; deadline_at: Date }[]>`
    SELECT closed_at, deadline_at FROM race_events WHERE id = ${eventId}`;
  if (!event) return;
  if (!event.closed_at && event.deadline_at > now) {
    await scheduleClose(eventId, event.deadline_at, now);
    return;
  }
  await closeEvent(eventId, now);
}

/** 封存所有逾期但尚未封存的場次。 */
export async function sweepOverdue(now: Date = new Date()): Promise<number> {
  const overdue = await sql<{ id: string }[]>`
    SELECT id FROM race_events WHERE closed_at IS NULL AND deadline_at <= ${now}`;
  for (const { id } of overdue) {
    await closeEvent(id, now).catch((err) => console.error(`[close] 場次 ${id} 封存失敗：`, err));
  }
  return overdue.length;
}
