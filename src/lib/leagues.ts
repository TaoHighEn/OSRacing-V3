import type { TransactionSql } from "postgres";
import { lineupNotice } from "./bot/messages";
import { closeEvent, scheduleClose } from "./close";
import { eventDeadline, formatDate, TIME_PATTERN } from "./dates";
import { playerLabel, sql } from "./db";
import { pushMessages } from "./line";
import { eventMatchColumns, eventMatchJoins, type EventMatch, type MatchStatus } from "./matches";
import type { LeagueFormat } from "./schedule";
import { isZeroOne, itemAutoName, MAX_ITEM_GAMES, type ItemGame } from "./item-games";
import { getLineChannel } from "./teams";

/**
 * 聯賽（leagues）由各隊共用，只提供聯賽資訊：名稱、比賽日、開賽時間、說明、比賽項目。
 * 建立、修改、比賽項目與開賽都由系統管理員負責；隊伍只能參加（待開賽時）與安排自己的出賽人員。
 * 各隊以 races 參加聯賽，登記開始時間、登記截止時間與啟用與否由各隊自己設定。
 * 開賽後賽制與賽程固定（開賽、完賽見 league-lifecycle.ts）。
 */

export type LeagueStatus = "pending" | "active" | "finished";
export const LEAGUE_STATUS: Record<LeagueStatus, { label: string; tone: string }> = {
  pending: { label: "待開賽", tone: "pending" },
  active: { label: "開賽", tone: "yes" },
  finished: { label: "完賽", tone: "no" },
};

export type League = {
  id: string;
  name: string;
  weekdays: number[];
  start_time: string;
  note: string;
  status: LeagueStatus;
  format: LeagueFormat | null;
  started_at: Date | null;
  finished_at: Date | null;
};

/**
 * 聯賽的比賽項目（一局）。games：這一局的場次（1～3 場，見 item-games.ts）；
 * game_type_id 與第 1 場相同，舊資料沒對應到比賽項目清單時為 null、games 為空（不讓分）。
 */
export type LeagueItem = {
  id: string;
  league_id: string;
  name: string;
  slots: number;
  position: number;
  game_type_id: string | null;
  /** 團體賽：同隊選手合打一個分數，讓分依兩隊合計計算。 */
  team_game: boolean;
  games: ItemGame[];
};

export type LeagueRow = League & { team_count: number; item_count: number; my_race_id: string | null };

const leagueColumns = () => sql`
  l.id, l.name, l.weekdays, l.start_time, l.note, l.status, l.format, l.started_at, l.finished_at`;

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
    SELECT i.id, i.league_id, i.name, i.slots, i.position, i.game_type_id, i.team_game,
      COALESCE((
        SELECT json_agg(json_build_object('game_no', g.game_no, 'game_type_id', g.game_type_id::text, 'name', t.name, 'xuefen', g.xuefen) ORDER BY g.game_no)
        FROM league_item_games g JOIN game_types t ON t.id = g.game_type_id WHERE g.item_id = i.id
      ), '[]'::json) AS games
    FROM league_items i
    WHERE i.league_id = ${leagueId} ORDER BY i.position, i.id`;
}

export async function listLeagueTeams(leagueId: string): Promise<{ race_id: string; team_id: string; team_name: string; active: boolean }[]> {
  return sql`
    SELECT r.id AS race_id, r.team_id, t.name AS team_name, (r.active AND t.disabled_at IS NULL) AS active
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

/** 系統管理員建立聯賽，狀態為待開賽；各隊自行參加。 */
export async function createLeague(input: LeagueInput): Promise<string> {
  const [league] = await sql<{ id: string }[]>`
    INSERT INTO leagues (name, weekdays, start_time, note)
    VALUES (${input.name}, ${input.weekdays}, ${input.startTime}, ${input.note})
    RETURNING id`;
  return league.id;
}

/**
 * 修改聯賽資訊。觸發器會同步到所有參加的隊伍。開賽後只能改名稱與說明，比賽日與開賽時間已隨賽程固定。
 * 開賽時間改變時，各隊未截止的場次一併更新開賽與截止時間；截止時間由各隊的設定決定。
 * 回傳各隊截止時間的檢查錯誤（例如某隊的截止時間晚於新的開賽時間），有錯誤時不修改。
 */
export async function updateLeague(leagueId: string, input: LeagueInput): Promise<string | null> {
  const started = await sql`
    UPDATE leagues SET name = ${input.name}, note = ${input.note} WHERE id = ${leagueId} AND status <> 'pending' RETURNING id`;
  if (started.length > 0) return null;
  const teams = await sql<{ team_name: string; signup_deadline: string | null }[]>`
    SELECT t.name AS team_name, r.signup_deadline FROM races r JOIN teams t ON t.id = r.team_id
    WHERE r.league_id = ${leagueId} AND r.signup_deadline IS NOT NULL AND r.signup_deadline > ${input.startTime}
      AND t.disabled_at IS NULL`;
  if (teams.length > 0) {
    return `${teams.map((t) => `${t.team_name}（截止 ${t.signup_deadline}）`).join("、")} 的登記截止時間晚於新的開賽時間 ${input.startTime}，請該隊先調整`;
  }
  // 停用的隊伍無法自行調整：太晚的截止時間改回預設（開賽時間）。
  await sql`
    UPDATE races r SET signup_deadline = NULL FROM teams t
    WHERE t.id = r.team_id AND t.disabled_at IS NOT NULL AND r.league_id = ${leagueId} AND r.signup_deadline > ${input.startTime}`;
  await sql`
    UPDATE leagues SET name = ${input.name}, weekdays = ${input.weekdays}, start_time = ${input.startTime}, note = ${input.note}
    WHERE id = ${leagueId} AND status = 'pending'`;
  const races = await sql<{ id: string; start_time: string; signup_deadline: string | null }[]>`
    SELECT id, start_time, signup_deadline FROM races WHERE league_id = ${leagueId}`;
  for (const race of races) await applyTimesToOpenEvents(race.id, race.start_time, race.signup_deadline);
  return null;
}

/**
 * 刪除聯賽：各隊未截止的場次一併刪除，已封存的場次保留（race_id 變成 NULL）。
 * 賽程中只要有一場已送出排賽或有戰績，就不能刪除。回傳錯誤訊息，成功回傳 null。
 */
export async function deleteLeague(leagueId: string): Promise<string | null> {
  return sql.begin(async (tx) => {
    await tx`SELECT 1 FROM leagues WHERE id = ${leagueId} FOR UPDATE`;
    const used = await tx`
      SELECT 1 FROM league_matches m JOIN league_rounds d ON d.id = m.round_id
      WHERE d.league_id = ${leagueId}
        AND (m.status <> 'scheduled' OR EXISTS (SELECT 1 FROM match_lineups ml WHERE ml.match_id = m.id)) LIMIT 1`;
    if (used.length > 0) return "這個聯賽已經有隊伍送出排賽或有戰績紀錄，不能刪除";
    await tx`
      DELETE FROM race_events
      WHERE closed_at IS NULL AND race_id IN (SELECT id FROM races WHERE league_id = ${leagueId})`;
    await tx`DELETE FROM leagues WHERE id = ${leagueId}`;
    return null;
  });
}

// ---- 參加 / 退出 ----

/** 參加聯賽，只限待開賽。已參加就回傳原本的 race id；已開賽或完賽回傳 null。 */
export async function joinLeague(teamId: string, leagueId: string): Promise<string | null> {
  // FOR SHARE 與開賽的 FOR UPDATE 互斥：開賽那一刻送出的參加不會漏排進賽程。
  const [race] = await sql<{ id: string }[]>`
    INSERT INTO races (team_id, league_id)
    SELECT ${teamId}, l.id FROM leagues l WHERE l.id = ${leagueId} AND l.status = 'pending' FOR SHARE
    ON CONFLICT (league_id, team_id) DO UPDATE SET team_id = EXCLUDED.team_id
    RETURNING id`;
  return race?.id ?? null;
}

/** 退出聯賽（刪除本隊的參加紀錄、成員與未截止的場次），只限待開賽：開賽後賽程已固定。 */
export async function leaveLeague(teamId: string, raceId: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [race] = await tx`
      SELECT r.id FROM races r JOIN leagues l ON l.id = r.league_id
      WHERE r.id = ${raceId} AND r.team_id = ${teamId} AND l.status = 'pending' FOR UPDATE`;
    if (!race) return false;
    await tx`DELETE FROM race_events WHERE race_id = ${raceId} AND closed_at IS NULL`;
    await tx`DELETE FROM races WHERE id = ${raceId}`;
    return true;
  });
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

// ---- 比賽項目 ----

export type ItemGameInput = { gameTypeId: string; xuefen: boolean };
/** 局名不另外填，一律用場次名稱組成（例如「701（雪分）＋Cricket」）。 */
export type ItemInput = { slots: number; games: ItemGameInput[] };

/**
 * 表單欄位：slots、game_type_id_1～3、xuefen_1～3（prefix 用來區分同一個表單裡的多局）。
 * 第 1 場必填；第 2 場有填時，第 3 場（1:1 時的加賽）也要填。
 */
export function parseItem(formData: FormData, prefix = ""): ItemInput | { error: string } {
  const get = (key: string) => String(formData.get(prefix + key) ?? "").trim();
  const slots = Number(formData.get(prefix + "slots"));
  const ids = Array.from({ length: MAX_ITEM_GAMES }, (_, i) => get(`game_type_id_${i + 1}`) || (i === 0 && !prefix ? get("game_type_id") : ""));
  if (!ids[0]) return { error: "請選擇第 1 場的比賽項目" };
  if (ids.some((id) => id && !/^\d{1,18}$/.test(id))) return { error: "請選擇比賽項目" };
  if (ids[2] && !ids[1]) return { error: "有加賽時要先設定第 2 場" };
  if (ids[1] && !ids[2]) return { error: "有第 2 場時，請設定 1:1 時的加賽項目" };
  if (!Number.isInteger(slots) || slots < 1 || slots > 8) return { error: "上場人數需為 1～8 人" };
  const games = ids.flatMap((id, i) => (id ? [{ gameTypeId: id, xuefen: formData.get(`${prefix}xuefen_${i + 1}`) === "on" }] : []));
  return { slots, games };
}

/**
 * 檢查各場的比賽項目（要啟用中；allowInactive 是這一局原本就用的項目，可以保留），
 * 雪分只能用在 01 遊戲，而且限多人賽（上場 2 人以上）。回傳各場名稱與局名（由場次名稱組成）。
 */
async function resolveGames(item: ItemInput, allowInactive: string[] = []): Promise<{ name: string; games: { id: string; name: string; xuefen: boolean }[] }> {
  if (item.games.length === 0 || item.games.length === 2 || item.games.length > MAX_ITEM_GAMES) throw new Error("一局為 1 場，或 2 場加 1 場加賽");
  const rows = await sql<{ id: string; name: string; active: boolean; scoring: string; base_score: number }[]>`
    SELECT id, name, active, scoring, base_score FROM game_types WHERE id IN ${sql(item.games.map((g) => g.gameTypeId))}`;
  const games = item.games.map((g) => {
    const row = rows.find((r) => r.id === g.gameTypeId);
    if (!row || (!row.active && !allowInactive.includes(g.gameTypeId))) throw new Error("找不到這個比賽項目，或已停用");
    if (g.xuefen && !isZeroOne(row)) throw new Error(`雪分只適用 01 遊戲，「${row.name}」不能勾選雪分`);
    if (g.xuefen && item.slots < 2) throw new Error("雪分限多人賽，上場人數要 2 人以上");
    return { id: row.id, name: row.name, xuefen: g.xuefen };
  });
  return { name: itemAutoName(games), games };
}

async function writeItemGames(tx: TransactionSql, itemId: string, games: { id: string; xuefen: boolean }[]): Promise<void> {
  await tx`DELETE FROM league_item_games WHERE item_id = ${itemId}`;
  await tx`INSERT INTO league_item_games ${tx(games.map((g, i) => ({ item_id: itemId, game_no: i + 1, game_type_id: g.id, xuefen: g.xuefen })))}`;
}

/** 比賽項目（賽制）開賽後固定，避免影響已排的人員與戰績。 */
async function requirePending(leagueId: string): Promise<void> {
  const rows = await sql`SELECT 1 FROM leagues WHERE id = ${leagueId} AND status = 'pending'`;
  if (rows.length === 0) throw new Error("聯賽已開賽，比賽項目不能再修改");
}

/** 這一局原本用的比賽項目（已停用的也可以保留）。 */
async function usedGameTypes(itemId: string): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    SELECT game_type_id::text AS id FROM league_item_games WHERE item_id = ${itemId}
    UNION SELECT game_type_id::text FROM league_items WHERE id = ${itemId} AND game_type_id IS NOT NULL`;
  return rows.map((r) => r.id);
}

export type ItemsSave = {
  /** 畫面上既有的各局（依目前順序）。 */
  updates: { id: string; item: ItemInput }[];
  /** 新增的局，接在最後面。 */
  adds: ItemInput[];
  /** 同時要刪除的局。 */
  remove?: string | null;
  /** 儲存後要上移（-1）或下移（1）的局。 */
  move?: { id: string; direction: -1 | 1 } | null;
};

/**
 * 一次儲存整個比賽項目表單：修改既有的局、新增、刪除、調整順序，在同一個交易裡完成；
 * 任何一局不合規定就全部不存，錯誤訊息標出是第幾局。回傳新增的局數。
 */
export async function saveItems(leagueId: string, input: ItemsSave): Promise<{ added: number }> {
  await requirePending(leagueId);
  const current = await listItems(leagueId);
  const known = new Set(current.map((it) => it.id));
  if (input.updates.some((u) => !known.has(u.id)) || (input.remove && !known.has(input.remove))) {
    throw new Error("比賽項目已被其他人修改，請重新整理後再試");
  }
  if (current.some((it) => it.id !== input.remove && !input.updates.some((u) => u.id === it.id))) {
    throw new Error("比賽項目已被其他人修改，請重新整理後再試");
  }
  const label = (n: number, err: unknown) => new Error(`第 ${n} 局：${err instanceof Error ? err.message : String(err)}`);
  const kept = input.updates.filter((u) => u.id !== input.remove);
  type Resolved = { slots: number; name: string; games: { id: string; name: string; xuefen: boolean }[] };
  const updates: (Resolved & { id: string })[] = [];
  for (const [i, u] of kept.entries()) {
    try {
      updates.push({ id: u.id, slots: u.item.slots, ...(await resolveGames(u.item, await usedGameTypes(u.id))) });
    } catch (err) {
      throw label(i + 1, err);
    }
  }
  const adds: Resolved[] = [];
  for (const [i, item] of input.adds.entries()) {
    try {
      adds.push({ slots: item.slots, ...(await resolveGames(item)) });
    } catch (err) {
      throw label(kept.length + i + 1, err);
    }
  }
  await sql.begin(async (tx) => {
    if (input.remove) await tx`DELETE FROM league_items WHERE id = ${input.remove} AND league_id = ${leagueId}`;
    for (const u of updates) {
      await tx`UPDATE league_items SET name = ${u.name}, slots = ${u.slots}, game_type_id = ${u.games[0].id} WHERE id = ${u.id} AND league_id = ${leagueId}`;
      await writeItemGames(tx, u.id, u.games);
      await tx`DELETE FROM event_lineups WHERE item_id = ${u.id} AND slot > ${u.slots}`;
    }
    const order = updates.map((u) => u.id);
    for (const a of adds) {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO league_items (league_id, name, slots, position, game_type_id)
        VALUES (${leagueId}, ${a.name}, ${a.slots}, 0, ${a.games[0].id}) RETURNING id`;
      await writeItemGames(tx, row.id, a.games);
      order.push(row.id);
    }
    const i = input.move ? order.indexOf(input.move.id) : -1;
    const j = i + (input.move?.direction ?? 0);
    if (i >= 0 && j >= 0 && j < order.length) [order[i], order[j]] = [order[j], order[i]];
    for (const [index, id] of order.entries()) await tx`UPDATE league_items SET position = ${index + 1} WHERE id = ${id}`;
  });
  return { added: adds.length };
}

/** 新增一局，回傳局名。 */
export async function addItem(leagueId: string, item: ItemInput): Promise<string> {
  await requirePending(leagueId);
  const { name, games } = await resolveGames(item);
  await sql.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO league_items (league_id, name, slots, position, game_type_id)
      VALUES (${leagueId}, ${name}, ${item.slots},
              (SELECT COALESCE(max(position), 0) + 1 FROM league_items WHERE league_id = ${leagueId}), ${games[0].id})
      RETURNING id`;
    await writeItemGames(tx, row.id, games);
  });
  return name;
}

/** 修改一局，回傳局名；找不到時回傳 null。人數減少時，超出的已排人員一併移除。 */
export async function updateItem(leagueId: string, itemId: string, item: ItemInput): Promise<string | null> {
  await requirePending(leagueId);
  if (!/^\d{1,18}$/.test(itemId)) return null;
  const [current] = await sql<{ game_type_id: string | null }[]>`SELECT game_type_id FROM league_items WHERE id = ${itemId} AND league_id = ${leagueId}`;
  if (!current) return null;
  const used = await sql<{ id: string }[]>`SELECT game_type_id::text AS id FROM league_item_games WHERE item_id = ${itemId}`;
  const { name, games } = await resolveGames(item, [...used.map((u) => u.id), ...(current.game_type_id ? [current.game_type_id] : [])]);
  return sql.begin(async (tx) => {
    const rows = await tx`
      UPDATE league_items SET name = ${name}, slots = ${item.slots}, game_type_id = ${games[0].id}
      WHERE id = ${itemId} AND league_id = ${leagueId} RETURNING id`;
    if (rows.length === 0) return null;
    await writeItemGames(tx, itemId, games);
    await tx`DELETE FROM event_lineups WHERE item_id = ${itemId} AND slot > ${item.slots}`;
    return name;
  });
}

export async function moveItem(leagueId: string, itemId: string, direction: -1 | 1): Promise<void> {
  await requirePending(leagueId);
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
  await requirePending(leagueId);
  await sql`DELETE FROM league_items WHERE id = ${itemId} AND league_id = ${leagueId}`;
}

// ---- 出賽安排（各隊、各比賽日） ----

export type LineupEvent = EventMatch & {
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
  /** 對戰目前的狀態；V3 留下的舊場次沒有對戰，為 null。 */
  match_status: MatchStatus | null;
  /** 本隊最近一次把排賽送到系統的時間。 */
  lineup_submitted_at: Date | null;
};

export async function getLineupEvent(teamId: string, eventId: string): Promise<LineupEvent | null> {
  if (!/^\d+$/.test(eventId)) return null;
  const [row] = await sql<LineupEvent[]>`
    SELECT e.id, e.team_id, e.race_id, r.league_id, r.name AS race_name, e.event_date::text AS event_date,
           e.start_time, r.note, e.closed_at, e.lineup_sent_at, e.lineup_recipients,
           m.status AS match_status, ${eventMatchColumns()},
           (SELECT ml.submitted_at FROM match_lineups ml WHERE ml.match_id = m.id AND ml.team_id = e.team_id) AS lineup_submitted_at
    FROM race_events e JOIN races r ON r.id = e.race_id ${eventMatchJoins()}
    WHERE e.id = ${eventId} AND e.team_id = ${teamId}`;
  return row ?? null;
}

export type Candidate = { id: string; label: string; has_line: boolean; status: "yes" | "no" | null };

/**
 * 可排上場的人：本隊所有聯賽成員，不論有沒有回覆（隊長可以先排、成員之後再回覆，或臨時換人）。
 * 附上這一場的回覆，排序為參加 → 未回覆 → 不參加，畫面上標示給隊長參考。
 */
export async function listCandidates(eventId: string, raceId: string): Promise<Candidate[]> {
  return sql<Candidate[]>`
    SELECT p.id, player_label(p.name, p.nickname) AS label,
           (p.line_user_id IS NOT NULL AND p.line_followed) AS has_line, en.status
    FROM race_players rp
    JOIN players p ON p.id = rp.player_id
    LEFT JOIN entries en ON en.event_id = ${eventId} AND en.player_id = p.id
    WHERE rp.race_id = ${raceId}
    ORDER BY CASE en.status WHEN 'yes' THEN 0 WHEN 'no' THEN 2 ELSE 1 END, en.updated_at, p.id`;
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
 * 只接受本隊的聯賽成員（listCandidates），同一個項目不可重複排同一人。
 */
export async function saveLineup(teamId: string, eventId: string, assignments: Map<string, string>): Promise<void> {
  const event = await getLineupEvent(teamId, eventId);
  if (!event) throw new Error("找不到場次");
  if (event.match_status && event.match_status !== "scheduled") throw new Error("雙方排賽已交換，不能再修改；需要換人請洽系統管理員退回排賽");
  const items = await listItems(event.league_id);
  const allowed = new Set((await listCandidates(event.id, event.race_id)).map((c) => c.id));
  const rows: { item_id: string; slot: number; player_id: string }[] = [];
  for (const item of items) {
    const seen = new Set<string>();
    for (let slot = 1; slot <= item.slots; slot++) {
      const playerId = assignments.get(`${item.id}:${slot}`) ?? "";
      if (!playerId) continue;
      if (!allowed.has(playerId)) throw new Error(`「${item.name}」排了不是本隊聯賽成員的人`);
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
        match: event,
        lineup: view.map(({ item, players }) => ({ item, players })),
      }),
    ]);
    sent++;
  }
  if (sent === 0) throw new Error(`排到的成員都收不到 LINE 訊息（未綁定或已封鎖 Bot）：${unreachable.join("、")}`);
  await sql`UPDATE race_events SET lineup_sent_at = now(), lineup_recipients = ${sent} WHERE id = ${event.id}`;
  return { sent, unreachable };
}
