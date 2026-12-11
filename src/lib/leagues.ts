import { lineupNotice } from "./bot/messages";
import { closeEvent, scheduleClose } from "./close";
import { eventDeadline, formatDate, isValidDate, TIME_PATTERN } from "./dates";
import { playerLabel, sql } from "./db";
import { pushMessages } from "./line";
import { getLineChannel } from "./teams";

/**
 * 聯賽（leagues）由各隊共用，只提供聯賽資訊：名稱、比賽日、開賽時間、說明、比賽項目。
 * 任何隊伍都可以建立、修改；刪除聯賽或比賽項目只限建立的隊伍與系統管理員。
 * 各隊以 races 參加聯賽，登記開始時間、登記截止時間、輪空日與啟用與否由各隊自己設定。
 */

export type League = {
  id: string;
  name: string;
  weekdays: number[];
  start_time: string;
  note: string;
  created_by_team: string | null;
  creator_name: string | null;
};

export type LeagueItem = { id: string; league_id: string; name: string; slots: number; position: number };

export type LeagueRow = League & { team_count: number; item_count: number; my_race_id: string | null };

const leagueColumns = () => sql`
  l.id, l.name, l.weekdays, l.start_time, l.note, l.created_by_team,
  COALESCE((SELECT t.name FROM teams t WHERE t.id = l.created_by_team), '系統管理員') AS creator_name`;

/** 所有聯賽，並標示 teamId 是否已參加（my_race_id）。 */
export async function listLeagues(teamId: string | null): Promise<LeagueRow[]> {
  return sql<LeagueRow[]>`
    SELECT ${leagueColumns()},
      (SELECT count(*)::int FROM races r WHERE r.league_id = l.id) AS team_count,
      (SELECT count(*)::int FROM league_items i WHERE i.league_id = l.id) AS item_count,
      (SELECT r.id FROM races r WHERE r.league_id = l.id AND r.team_id = ${teamId}) AS my_race_id
    FROM leagues l ORDER BY l.id`;
}

export async function getLeague(id: string): Promise<League | null> {
  if (!/^\d+$/.test(id)) return null;
  const [row] = await sql<League[]>`SELECT ${leagueColumns()} FROM leagues l WHERE l.id = ${id}`;
  return row ?? null;
}

export async function listItems(leagueId: string): Promise<LeagueItem[]> {
  return sql<LeagueItem[]>`
    SELECT id, league_id, name, slots, position FROM league_items
    WHERE league_id = ${leagueId} ORDER BY position, id`;
}

export async function listLeagueTeams(leagueId: string): Promise<{ race_id: string; team_id: string; team_name: string; active: boolean }[]> {
  return sql`
    SELECT r.id AS race_id, r.team_id, t.name AS team_name, r.active
    FROM races r JOIN teams t ON t.id = r.team_id
    WHERE r.league_id = ${leagueId} ORDER BY t.id`;
}

// ---- 聯賽資訊 ----

export type LeagueInput = { name: string; weekdays: number[]; startTime: string; note: string };

export function parseLeague(formData: FormData): LeagueInput | { error: string } {
  const get = (key: string) => String(formData.get(key) ?? "").trim();
  const name = get("name");
  const startTime = get("start_time");
  const note = get("note");
  const weekdays = [...new Set(formData.getAll("weekdays").map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  if (!name) return { error: "請輸入聯賽名稱" };
  if (name.length > 40) return { error: "聯賽名稱最多 40 字" };
  if (weekdays.length === 0) return { error: "請至少選擇一個比賽日" };
  if (!TIME_PATTERN.test(startTime)) return { error: "開賽時間格式不正確" };
  if (note.length > 100) return { error: "說明最多 100 字" };
  return { name, weekdays, startTime, note };
}

/** 建立聯賽，建立的隊伍同時參加（使用預設的登記時間）。回傳該隊的 race id。 */
export async function createLeague(teamId: string, input: LeagueInput): Promise<{ leagueId: string; raceId: string }> {
  return sql.begin(async (tx) => {
    const [league] = await tx<{ id: string }[]>`
      INSERT INTO leagues (name, weekdays, start_time, note, created_by_team)
      VALUES (${input.name}, ${input.weekdays}, ${input.startTime}, ${input.note}, ${teamId})
      RETURNING id`;
    const [race] = await tx<{ id: string }[]>`
      INSERT INTO races (team_id, league_id) VALUES (${teamId}, ${league.id}) RETURNING id`;
    return { leagueId: league.id, raceId: race.id };
  });
}

/** 系統管理員建立聯賽：不屬於任何隊伍，也不自動讓任何隊伍參加。 */
export async function createSystemLeague(input: LeagueInput): Promise<string> {
  const [league] = await sql<{ id: string }[]>`
    INSERT INTO leagues (name, weekdays, start_time, note, created_by_team)
    VALUES (${input.name}, ${input.weekdays}, ${input.startTime}, ${input.note}, NULL)
    RETURNING id`;
  return league.id;
}

/**
 * 修改聯賽資訊。觸發器會同步到所有參加的隊伍。
 * 開賽時間改變時，各隊未截止的場次一併更新開賽與截止時間；截止時間由各隊的設定決定。
 * 回傳各隊截止時間的檢查錯誤（例如某隊的截止時間晚於新的開賽時間），有錯誤時不修改。
 */
export async function updateLeague(leagueId: string, input: LeagueInput): Promise<string | null> {
  const teams = await sql<{ team_name: string; signup_deadline: string | null }[]>`
    SELECT t.name AS team_name, r.signup_deadline FROM races r JOIN teams t ON t.id = r.team_id
    WHERE r.league_id = ${leagueId} AND r.signup_deadline IS NOT NULL AND r.signup_deadline > ${input.startTime}`;
  if (teams.length > 0) {
    return `${teams.map((t) => `${t.team_name}（截止 ${t.signup_deadline}）`).join("、")} 的登記截止時間晚於新的開賽時間 ${input.startTime}，請該隊先調整`;
  }
  await sql`
    UPDATE leagues SET name = ${input.name}, weekdays = ${input.weekdays}, start_time = ${input.startTime}, note = ${input.note}
    WHERE id = ${leagueId}`;
  const races = await sql<{ id: string; start_time: string; signup_deadline: string | null }[]>`
    SELECT id, start_time, signup_deadline FROM races WHERE league_id = ${leagueId}`;
  for (const race of races) await applyTimesToOpenEvents(race.id, race.start_time, race.signup_deadline);
  return null;
}

/** 只有建立的隊伍可以刪除（系統管理員另行處理）。 */
export function canDelete(league: League, teamId: string | null): boolean {
  return teamId !== null && league.created_by_team === teamId;
}

/** 刪除聯賽：各隊未截止的場次一併刪除，已封存的場次保留（race_id 變成 NULL）。 */
export async function deleteLeague(leagueId: string): Promise<void> {
  await sql`
    DELETE FROM race_events
    WHERE closed_at IS NULL AND race_id IN (SELECT id FROM races WHERE league_id = ${leagueId})`;
  await sql`DELETE FROM leagues WHERE id = ${leagueId}`;
}

// ---- 參加 / 退出 ----

export async function joinLeague(teamId: string, leagueId: string): Promise<string> {
  const [race] = await sql<{ id: string }[]>`
    INSERT INTO races (team_id, league_id) VALUES (${teamId}, ${leagueId})
    ON CONFLICT (league_id, team_id) DO UPDATE SET team_id = EXCLUDED.team_id
    RETURNING id`;
  return race.id;
}

/** 退出聯賽（刪除本隊的參加紀錄、成員與未截止的場次）。聯賽本身保留給其他隊伍。 */
export async function leaveLeague(teamId: string, raceId: string): Promise<void> {
  await sql`DELETE FROM race_events WHERE race_id = ${raceId} AND team_id = ${teamId} AND closed_at IS NULL`;
  await sql`DELETE FROM races WHERE id = ${raceId} AND team_id = ${teamId}`;
}

// ---- 各隊的登記時間 ----

/** 把時間套用到這一隊未截止的場次；已封存的不動。新截止時間若已過，立刻封存。 */
export async function applyTimesToOpenEvents(raceId: string, startTime: string, deadline: string | null): Promise<void> {
  const open = await sql<{ id: string; event_date: string }[]>`
    SELECT id, event_date::text AS event_date FROM race_events
    WHERE race_id = ${raceId} AND closed_at IS NULL`;
  const now = new Date();
  for (const event of open) {
    const deadlineAt = eventDeadline(event.event_date, startTime, deadline);
    await sql`
      UPDATE race_events SET start_time = ${startTime}, deadline_at = ${deadlineAt}
      WHERE id = ${event.id} AND closed_at IS NULL`;
    if (deadlineAt <= now) {
      await closeEvent(event.id, now).catch((err) => console.error(`[race] 場次 ${event.id} 封存失敗：`, err));
    } else {
      await scheduleClose(event.id, deadlineAt, now);
    }
  }
}

// ---- 輪空日（各隊自訂） ----

/** 新增本隊的輪空日，並取消本隊當天未截止的場次。回傳是否有取消場次。 */
export async function addRaceByeDate(teamId: string, raceId: string, date: string): Promise<boolean> {
  if (!isValidDate(date)) throw new Error("請選擇正確的輪空日期");
  await sql`INSERT INTO race_bye_dates (race_id, bye_date) VALUES (${raceId}, ${date}) ON CONFLICT DO NOTHING`;
  // 當天的通知可能已發出：取消未截止的場次（之後按鈕會回覆「找不到這場比賽」）。已封存的不動。
  const cancelled = await sql`
    DELETE FROM race_events
    WHERE race_id = ${raceId} AND team_id = ${teamId} AND event_date = ${date} AND closed_at IS NULL
    RETURNING id`;
  return cancelled.length > 0;
}

export async function removeRaceByeDate(raceId: string, date: string): Promise<void> {
  if (!isValidDate(date)) return;
  await sql`DELETE FROM race_bye_dates WHERE race_id = ${raceId} AND bye_date = ${date}`;
}

// ---- 比賽項目 ----

export function parseItem(formData: FormData): { name: string; slots: number } | { error: string } {
  const name = String(formData.get("item_name") ?? "").trim();
  const slots = Number(formData.get("slots"));
  if (!name) return { error: "請輸入項目名稱" };
  if (name.length > 30) return { error: "項目名稱最多 30 字" };
  if (!Number.isInteger(slots) || slots < 1 || slots > 8) return { error: "上場人數需為 1～8 人" };
  return { name, slots };
}

export async function addItem(leagueId: string, item: { name: string; slots: number }): Promise<void> {
  await sql`
    INSERT INTO league_items (league_id, name, slots, position)
    VALUES (${leagueId}, ${item.name}, ${item.slots},
            (SELECT COALESCE(max(position), 0) + 1 FROM league_items WHERE league_id = ${leagueId}))`;
}

/** 修改項目。人數減少時，超出的已排人員一併移除。 */
export async function updateItem(leagueId: string, itemId: string, item: { name: string; slots: number }): Promise<boolean> {
  const rows = await sql`
    UPDATE league_items SET name = ${item.name}, slots = ${item.slots}
    WHERE id = ${itemId} AND league_id = ${leagueId} RETURNING id`;
  if (rows.length === 0) return false;
  await sql`DELETE FROM event_lineups WHERE item_id = ${itemId} AND slot > ${item.slots}`;
  return true;
}

export async function moveItem(leagueId: string, itemId: string, direction: -1 | 1): Promise<void> {
  const items = await listItems(leagueId);
  const i = items.findIndex((it) => it.id === itemId);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
  await sql.begin(async (tx) => {
    for (const [index, it] of items.entries()) {
      await tx`UPDATE league_items SET position = ${index + 1} WHERE id = ${it.id}`;
    }
  });
}

export async function deleteItem(leagueId: string, itemId: string): Promise<void> {
  await sql`DELETE FROM league_items WHERE id = ${itemId} AND league_id = ${leagueId}`;
}

// ---- 出賽安排（各隊、各比賽日） ----

export type LineupEvent = {
  id: string;
  team_id: string;
  race_id: string;
  league_id: string;
  race_name: string;
  event_date: string;
  start_time: string;
  note: string;
  closed_at: Date | null;
  lineup_sent_at: Date | null;
  lineup_recipients: number | null;
};

export async function getLineupEvent(teamId: string, eventId: string): Promise<LineupEvent | null> {
  if (!/^\d+$/.test(eventId)) return null;
  const [row] = await sql<LineupEvent[]>`
    SELECT e.id, e.team_id, e.race_id, r.league_id, r.name AS race_name, e.event_date::text AS event_date,
           e.start_time, r.note, e.closed_at, e.lineup_sent_at, e.lineup_recipients
    FROM race_events e JOIN races r ON r.id = e.race_id
    WHERE e.id = ${eventId} AND e.team_id = ${teamId}`;
  return row ?? null;
}

export type Candidate = { id: string; label: string; has_line: boolean };

/** 可排上場的人：這一場回覆「參加」的本隊聯賽成員。 */
export async function listCandidates(eventId: string, raceId: string): Promise<Candidate[]> {
  return sql<Candidate[]>`
    SELECT p.id, player_label(p.name, p.nickname) AS label,
           (p.line_user_id IS NOT NULL AND p.line_followed) AS has_line
    FROM entries en JOIN players p ON p.id = en.player_id
    WHERE en.event_id = ${eventId} AND en.status = 'yes'
      AND EXISTS (SELECT 1 FROM race_players rp WHERE rp.race_id = ${raceId} AND rp.player_id = p.id)
    ORDER BY en.updated_at, p.id`;
}

export type LineupSlot = { item_id: string; slot: number; player_id: string; label: string };

export async function getLineup(eventId: string): Promise<LineupSlot[]> {
  return sql<LineupSlot[]>`
    SELECT l.item_id, l.slot, l.player_id, player_label(p.name, p.nickname) AS label
    FROM event_lineups l JOIN players p ON p.id = l.player_id
    WHERE l.event_id = ${eventId} ORDER BY l.item_id, l.slot`;
}

/**
 * 儲存出賽安排。assignments 的鍵為 `${itemId}:${slot}`，值為 player id（空字串表示不排）。
 * 只接受這一場回覆「參加」的成員，同一個項目不可重複排同一人。
 */
export async function saveLineup(teamId: string, eventId: string, assignments: Map<string, string>): Promise<void> {
  const event = await getLineupEvent(teamId, eventId);
  if (!event) throw new Error("找不到場次");
  const items = await listItems(event.league_id);
  const allowed = new Set((await listCandidates(event.id, event.race_id)).map((c) => c.id));
  const rows: { item_id: string; slot: number; player_id: string }[] = [];
  for (const item of items) {
    const seen = new Set<string>();
    for (let slot = 1; slot <= item.slots; slot++) {
      const playerId = assignments.get(`${item.id}:${slot}`) ?? "";
      if (!playerId) continue;
      if (!allowed.has(playerId)) throw new Error(`「${item.name}」排了沒有回覆參加的成員`);
      if (seen.has(playerId)) throw new Error(`「${item.name}」重複排了同一位成員`);
      seen.add(playerId);
      rows.push({ item_id: item.id, slot, player_id: playerId });
    }
  }
  await sql.begin(async (tx) => {
    await tx`DELETE FROM event_lineups WHERE event_id = ${event.id}`;
    for (const r of rows) {
      await tx`INSERT INTO event_lineups (event_id, item_id, slot, player_id) VALUES (${event.id}, ${r.item_id}, ${r.slot}, ${r.player_id})`;
    }
  });
}

export type LineupView = { item: string; players: string[] };

export async function lineupView(event: LineupEvent): Promise<LineupView[]> {
  const [items, lineup] = await Promise.all([listItems(event.league_id), getLineup(event.id)]);
  return items.map((item) => ({
    item: item.name,
    players: lineup.filter((l) => l.item_id === item.id).map((l) => l.label),
  }));
}

/**
 * 透過隊伍自己的 LINE Bot 傳送出賽安排給有排到的成員（每人一則，計入隊伍的訊息額度）。
 * 每位成員收到完整安排，並標出自己的項目。回傳傳送人數與收不到的人。
 */
export async function sendLineup(teamId: string, eventId: string): Promise<{ sent: number; unreachable: string[] }> {
  const event = await getLineupEvent(teamId, eventId);
  if (!event) throw new Error("找不到場次");
  const [items, lineup] = await Promise.all([listItems(event.league_id), getLineup(event.id)]);
  if (lineup.length === 0) throw new Error("還沒有排任何人上場");
  const view = items.map((item) => ({
    id: item.id,
    item: item.name,
    players: lineup.filter((l) => l.item_id === item.id).map((l) => l.label),
  }));
  const people = await sql<{ id: string; name: string; nickname: string; line_user_id: string | null; line_followed: boolean }[]>`
    SELECT id, name, nickname, line_user_id, line_followed FROM players
    WHERE team_id = ${teamId} AND id IN ${sql([...new Set(lineup.map((l) => l.player_id))])}`;
  const channel = await getLineChannel(teamId);
  let sent = 0;
  const unreachable: string[] = [];
  for (const person of people) {
    if (!person.line_user_id || !person.line_followed) {
      unreachable.push(playerLabel(person));
      continue;
    }
    const mine = view.filter((v) => lineup.some((l) => l.item_id === v.id && l.player_id === person.id)).map((v) => v.item);
    await pushMessages(channel, person.line_user_id, [
      lineupNotice({
        raceName: event.race_name,
        date: formatDate(event.event_date),
        startTime: event.start_time,
        note: event.note,
        mine,
        lineup: view.map(({ item, players }) => ({ item, players })),
      }),
    ]);
    sent++;
  }
  if (sent === 0) throw new Error(`排到的成員都收不到 LINE 訊息（未綁定或已封鎖 Bot）：${unreachable.join("、")}`);
  await sql`UPDATE race_events SET lineup_sent_at = now(), lineup_recipients = ${sent} WHERE id = ${event.id}`;
  return { sent, unreachable };
}

/** 本隊可以排出賽的場次：今天以後（含已截止封存）的場次。 */
export async function listLineupEvents(teamId: string, raceId: string, today: string): Promise<LineupEvent[]> {
  return sql<LineupEvent[]>`
    SELECT e.id, e.team_id, e.race_id, r.league_id, r.name AS race_name, e.event_date::text AS event_date,
           e.start_time, r.note, e.closed_at, e.lineup_sent_at, e.lineup_recipients
    FROM race_events e JOIN races r ON r.id = e.race_id
    WHERE e.team_id = ${teamId} AND e.race_id = ${raceId} AND e.event_date >= ${today}
    ORDER BY e.event_date`;
}
