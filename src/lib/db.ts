import postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

declare global {
  var __sql: Sql | undefined;
}

function connect(): Sql {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("缺少 DATABASE_URL");
  // Neon 的 pooled 連線不支援 prepared statements；Serverless 每個執行個體一條連線就夠。
  return postgres(url, { max: 1, prepare: false, idle_timeout: 20, connect_timeout: 10 });
}

// 延遲到第一次查詢才連線，避免建置階段就需要資料庫。
export const sql: Sql = new Proxy((() => {}) as unknown as Sql, {
  apply(_t, _this, args) {
    globalThis.__sql ??= connect();
    return Reflect.apply(globalThis.__sql as unknown as (...a: unknown[]) => unknown, undefined, args);
  },
  get(_t, prop) {
    globalThis.__sql ??= connect();
    return Reflect.get(globalThis.__sql, prop);
  },
});

/** 某隊參加某聯賽。name / weekdays / start_time / note 由聯賽同步；notify_time / signup_deadline / active 由各隊設定。 */
export type Race = {
  id: string;
  team_id: string;
  league_id: string;
  notify_time: string;
  name: string;
  weekdays: number[];
  start_time: string;
  signup_deadline: string | null;
  note: string;
  active: boolean;
};

export type Player = {
  id: string;
  team_id: string;
  name: string;
  nickname: string;
  note: string;
  line_user_id: string | null;
  line_display_name: string;
  line_followed: boolean;
  registered_at: Date | null;
};

/** 名單上顯示的名稱，與資料庫的 player_label() 相同。 */
export function playerLabel(player: Pick<Player, "name" | "nickname">): string {
  return player.nickname ? `${player.name}（${player.nickname}）` : player.name;
}

export type RaceEvent = {
  id: string;
  team_id: string;
  race_id: string | null;
  event_date: string;
  roster_token: string;
  start_time: string;
  deadline_at: Date;
  closed_at: Date | null;
  notified_at: Date | null;
  notify_error: string | null;
  recipients: number | null;
};

/**
 * 截止當下的名單快照，之後不再變動。成員以 player id 記錄，顯示時讀成員目前的姓名與綽號；
 * label 只在成員已被刪除時使用。
 */
export type RosterMember = { id: string | null; label: string; status: "yes" | "no" | null };

export type Roster = {
  race_name: string;
  note: string;
  members: RosterMember[];
};

export async function getSetting(key: string): Promise<string | null> {
  const rows = await sql<{ value: string }[]>`SELECT value FROM settings WHERE key = ${key}`;
  return rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await sql`
    INSERT INTO settings (key, value) VALUES (${key}, ${value})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
}

export async function listByeDates(raceId: string): Promise<string[]> {
  const rows = await sql<{ bye_date: string }[]>`
    SELECT bye_date::text AS bye_date FROM race_bye_dates WHERE race_id = ${raceId} ORDER BY bye_date`;
  return rows.map((row) => row.bye_date);
}
