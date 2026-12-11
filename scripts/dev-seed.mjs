// 本機預覽用的範例資料。只在 LINE_DRY_RUN=1 時執行，避免寫進正式資料庫。
import postgres from "postgres";

if (process.env.LINE_DRY_RUN !== "1") {
  console.error("[seed] 只能在本機模擬模式（LINE_DRY_RUN=1）執行。");
  process.exit(1);
}

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const [{ n }] = await sql`SELECT count(*)::int AS n FROM races`;
if (n > 0) {
  console.log("[seed] 已有資料，略過。");
  await sql.end();
  process.exit(0);
}

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", weekday: "short" }).format(new Date());
const todayIdx = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(today);

// 第一個隊伍由 schema 建立（帳號 osracing，首次登入用 ADMIN_PASSWORD）。
const [{ id: T1 }] = await sql`SELECT min(id) AS id FROM teams`;

// 聯賽由各隊共用；races 是「某隊參加某聯賽」，登記時間各隊自訂（開發時設 00:00，隨時可測通知）。
async function addLeague(teamId, name, weekdays, startTime, deadline, note, items = []) {
  const [league] = await sql`
    INSERT INTO leagues (name, weekdays, start_time, note, created_by_team)
    VALUES (${name}, ${weekdays}, ${startTime}, ${note}, ${teamId}) RETURNING id`;
  for (const [i, [itemName, slots]] of items.entries()) {
    await sql`INSERT INTO league_items (league_id, name, slots, position) VALUES (${league.id}, ${itemName}, ${slots}, ${i + 1})`;
  }
  const [race] = await sql`
    INSERT INTO races (team_id, league_id, notify_time, signup_deadline)
    VALUES (${teamId}, ${league.id}, '00:00', ${deadline}) RETURNING id, league_id`;
  return race;
}

const races = [
  await addLeague(T1, '週四 501 聯賽', [todayIdx], '23:30', '23:00', '請提前 15 分鐘到場熱身，自備鏢',
    [['501 單打', 1], ['Cricket 雙打', 2], ['701 四人賽', 4]]),
  await addLeague(T1, '週末團體賽', [6], '21:00', null, '4 人一隊，Cricket + 701', [['Cricket', 4], ['701', 4]]),
  await addLeague(T1, '新手練習賽', [2, (todayIdx + 2) % 7], '20:30', null, ''),
];

const players = await sql`
  INSERT INTO players (team_id, name, nickname, line_user_id, line_display_name, registered_at) VALUES
    (${T1}, '王小明', '小明', 'Udev000000000000000000000000000002', 'Ming', now()),
    (${T1}, '林大偉', '阿偉', 'Udev000000000000000000000000000003', 'David', now()),
    (${T1}, '陳志豪', '豪哥', 'Udev100000000000000000000000000001', 'Howard', now()),
    (${T1}, '張雅婷', '', 'Udev100000000000000000000000000002', 'Tina', now()),
    (${T1}, '黃建宏', '宏仔', 'Udev100000000000000000000000000003', 'Hong', now()),
    (${T1}, '李舊資料', '', NULL, '', NULL)
  RETURNING id`;
const [p1, p2, p3, p4, p5, legacy] = players.map((p) => p.id);
const [league501, team, rookie] = races.map((r) => r.id);

for (const [race, list] of [[league501, [p1, p2, p3, p4, legacy]], [team, [p1, p3, p5]], [rookie, [p4, p5]]]) {
  for (const player of list) await sql`INSERT INTO race_players (race_id, player_id) VALUES (${race}, ${player})`;
}
await sql`
  INSERT INTO race_join_requests (race_id, player_id, status) VALUES
    (${team}, ${p2}, 'pending'), (${rookie}, ${p3}, 'pending')`;

await sql`
  UPDATE players SET note = CASE name
    WHEN '王小明' THEN '慣用 22g 鎢鋼鏢，Cricket 專家'
    WHEN '陳志豪' THEN '隊長・01 Rating 12'
    WHEN '張雅婷' THEN '新加入，練習中'
    WHEN '黃建宏' THEN '右手、站姿偏左'
    ELSE note END`;

// 過去三週的已封存場次，給成員介紹的出賽紀錄用。
const attendees = [[p1, p3, p4], [p1, p2, p3], [p1, p3]];
for (let w = 1; w <= 3; w++) {
  const [{ date }] = await sql`SELECT ((now() AT TIME ZONE 'Asia/Taipei')::date - ${w * 7}::int)::text AS date`;
  const yes = attendees[w - 1];
  const names = await sql`SELECT id, player_label(name, nickname) AS label FROM players WHERE id IN ${sql([p1, p2, p3, p4, legacy])}`;
  const label = (id) => names.find((n) => n.id === id).label;
  const statusOf = (id) => (id === legacy ? null : yes.includes(id) ? "yes" : "no");
  const roster = {
    race_name: "週四 501 聯賽",
    note: "",
    members: [p1, p2, p3, p4, legacy].map((id) => ({ id: String(id), label: label(id), status: statusOf(id) })),
  };
  const [event] = await sql`
    INSERT INTO race_events (team_id, race_id, event_date, signup_token, roster_token, start_time, deadline_at, notified_at, closed_at, roster, recipients)
    VALUES (${T1}, ${league501}, ${date}, ${"seed-s-" + w}, ${"seed-r-" + w}, '23:30',
            (${date}::date + time '23:00') AT TIME ZONE 'Asia/Taipei',
            (${date}::date + time '10:00') AT TIME ZONE 'Asia/Taipei',
            (${date}::date + time '23:00') AT TIME ZONE 'Asia/Taipei', ${sql.json(roster)}, 4)
    RETURNING id`;
  for (const id of [p1, p2, p3, p4]) {
    await sql`INSERT INTO entries (event_id, player_id, status, source) VALUES (${event.id}, ${id}, ${yes.includes(id) ? "yes" : "no"}, 'line')`;
  }
}

// 第二個隊伍：測試隊伍隔離與「其他隊伍」的成員介紹。帳號 taichung／密碼 taichung123。
const { hashPassword } = await import("./dev-hash.mjs");
const [{ id: T2 }] = await sql`
  INSERT INTO teams (name, login, password_hash) VALUES ('台中鏢客', 'taichung', ${await hashPassword("taichung123")})
  RETURNING id`;
// 台中隊也參加第一個聯賽（共用），另有自己的聯賽。
await sql`INSERT INTO races (team_id, league_id, notify_time, signup_deadline) VALUES (${T2}, ${races[0].league_id}, '00:00', '22:30')`;
const t2race = await addLeague(T2, '台中週三盃', [todayIdx], '22:00', '21:30', '台中北屯');
const t2players = await sql`
  INSERT INTO players (team_id, name, nickname, note, line_user_id, line_display_name, registered_at) VALUES
    (${T2}, '吳宗翰', '翰哥', '台中隊長', 'Udev000000000000000000000000000002', 'Han', now()),
    (${T2}, '蔡佩珊', '珊珊', '左手選手', 'Udev200000000000000000000000000001', 'Shan', now())
  RETURNING id`;
for (const { id } of t2players) await sql`INSERT INTO race_players (race_id, player_id) VALUES (${t2race.id}, ${id})`;

console.log("[seed] 已建立範例資料：隊伍 OSRacing（3 個聯賽、6 位成員、3 場歷史場次、2 筆待審核申請）與台中鏢客。");
await sql.end();
