// LINE Bot 完整流程的整合測試：用 PGlite 起一個真的 Postgres，LINE 走模擬模式。
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@vercel/queue", () => ({ send: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

const PORT = 55499;
let server: PGLiteSocketServer;
type Mods = {
  handler: typeof import("./bot/handler");
  line: typeof import("./line");
  notify: typeof import("./notify");
  rsvp: typeof import("./rsvp");
  memberships: typeof import("./memberships");
  db: typeof import("./db");
  teams: typeof import("./teams");
  players: typeof import("./players");
};
let m: Mods;
type Team = import("./teams").Team;
let T1: Team; // 升級前就存在的隊伍（schema 自動建立）
let T2: Team; // 新註冊的隊伍

const A = "Utest00000000000000000000000000000a";
const B = "Utest00000000000000000000000000000b";

function evt(userId: string, e: { type: string } & Record<string, unknown>): import("./bot/handler").LineEvent {
  return { replyToken: "r", source: { type: "user", userId }, ...e };
}
async function handle(team: Team, e: import("./bot/handler").LineEvent) {
  return m.handler.handleLineEvent(team, await m.teams.getLineChannel(team.id), e);
}
const say = (userId: string, text: string, team: Team = T1) => handle(team, evt(userId, { type: "message", message: { type: "text", text } }));
const press = (userId: string, data: string, team: Team = T1) => handle(team, evt(userId, { type: "postback", postback: { data } }));
const find = (userId: string, team: Team = T1) => m.players.findPlayerByLineUser(team.id, userId);
const json = (x: unknown) => JSON.stringify(x);
const taipeiToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const B2 = "Utest00000000000000000000000000000c"; // 第二隊的隊員
/** 比賽項目清單的 id（schema 預先填入 501、701、1101、Cricket…）。 */
const gt = async (name: string) => (await m.db.sql<{ id: string }[]>`SELECT id FROM game_types WHERE name = ${name}`)[0].id;
/** 只有一場的局。 */
const oneGame = async (name: string, slots: number) => ({ slots, games: [{ gameTypeId: await gt(name), xuefen: false }] });

/**
 * 正式流程的捷徑：在系統官方帳號註冊 → 申請 → 主隊核准 → 加主隊官方帳號好友（測試中 userId 相同，自動綁定）。
 * 回傳加好友時主隊官方帳號的回覆。
 */
async function enroll(userId: string, name: string, nickname: string, team: Team = T1) {
  const acc = await import("./accounts");
  const { account } = await acc.registerAccount(userId, name, nickname, "");
  await acc.applyToTeam(account.id, team.id);
  const app = (await acc.listTeamApplications(team.id, ["pending"])).find((a) => a.account_id === account.id)!;
  await acc.decideApplication(team.id, app.id, true);
  return handle(team, evt(userId, { type: "follow" }));
}

beforeAll(async () => {
  // TEST_DATABASE_URL：改用一個「空的」真實資料庫（例如本機記憶體不足以跑 PGlite 時）。
  if (process.env.TEST_DATABASE_URL) {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  } else {
    const db = await PGlite.create();
    server = new PGLiteSocketServer({ db, port: PORT, host: "127.0.0.1", maxConnections: 10 });
    await server.start();
    process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`;
  }
  process.env.LINE_DRY_RUN = "1";
  process.env.PLAYER_RATINGS = "off"; // 測試不連外部網站
  m = {
    handler: await import("./bot/handler"),
    line: await import("./line"),
    notify: await import("./notify"),
    rsvp: await import("./rsvp"),
    memberships: await import("./memberships"),
    db: await import("./db"),
    teams: await import("./teams"),
    players: await import("./players"),
  };
  await m.db.sql`SET client_min_messages = warning`;
  await m.db.sql.unsafe(await readFile(new URL("../../db/schema.sql", import.meta.url), "utf8"));
  // 今天（台灣）就是比賽日，截止在 23:59。
  const weekday = new Date(Date.now() + 8 * 3600_000).getUTCDay();
  [T1] = await m.teams.listTeams();
  const created = await m.teams.createTeam("第二隊", "Team2", "password-2");
  if ("error" in created) throw new Error(created.error);
  T2 = created.team;
  // 聯賽共用；races 為各隊參加。登記開始設 00:00，測試隨時可發通知。
  const [l1, l2] = await m.db.sql<{ id: string }[]>`
    INSERT INTO leagues (name, weekdays, start_time, status, format)
    VALUES ('測試聯賽', ${[weekday]}, '23:59', 'active', 'single'), ('第二隊聯賽', ${[weekday]}, '23:59', 'active', 'single')
    RETURNING id`;
  await m.db.sql`
    INSERT INTO races (team_id, league_id, notify_time, signup_deadline)
    VALUES (${T1.id}, ${l1.id}, '00:00', '23:58'), (${T2.id}, ${l2.id}, '00:00', '23:58')`;
  // 兩個聯賽今天各有一場，對手都是 T3（只當對手，沒有隊員）。
  const rival = await m.teams.createTeam("陪練隊", "rival", "password-3");
  if ("error" in rival) throw new Error(rival.error);
  for (const [league, home] of [[l1.id, T1.id], [l2.id, T2.id]]) {
    const [round] = await m.db.sql<{ id: string }[]>`
      INSERT INTO league_rounds (league_id, round_no, match_date) VALUES (${league}, 1, ${taipeiToday()}) RETURNING id`;
    await m.db.sql`
      INSERT INTO league_matches (round_id, home_team_id, away_team_id, scorer_team_id, sid)
      VALUES (${round.id}, ${home}, ${rival.team.id}, ${home}, ${"sid-" + league})`;
  }
}, 60_000);

afterAll(async () => {
  await m?.db.sql.end();
  await server?.stop();
});

describe("LINE Bot 流程", () => {
  it("隊伍官方帳號不能註冊：還不是成員的人被引導到飛鏢聯賽管理員", async () => {
    const welcome = json(await handle(T1, evt(A, { type: "follow" })));
    expect(welcome).toContain("OSRacing");
    expect(welcome).toContain("飛鏢聯賽管理員");
    expect(welcome).not.toContain("開始註冊");
    expect(json(await say(A, "註冊"))).toContain("飛鏢聯賽管理員");
    expect(json(await say(A, "聯賽"))).toContain("飛鏢聯賽管理員");
    expect(await find(A)).toBeNull();
  });

  it("主隊核准後加好友自動綁定；姓名、綽號在飛鏢聯賽管理員修改", async () => {
    // A 在第一個測試已經加過好友 → 核准當下就自動綁定（同一個 userId）
    expect(json(await enroll(A, "王小明", "小明"))).toContain("歡迎回來");
    expect(await find(A)).toMatchObject({ name: "王小明", nickname: "小明", line_followed: true });
    expect(json(await say(A, "修改資料"))).toContain("飛鏢聯賽管理員");
    const accounts = await import("./accounts");
    await accounts.registerAccount(A, "王大明", "", "");
    expect(await find(A)).toMatchObject({ name: "王大明", nickname: "" });
    // 已綁定的人再加一次好友：歡迎回來
    expect(json(await handle(T1, evt(A, { type: "follow" })))).toContain("歡迎回來");
  });

  it("申請加入聯賽 → 審核中 → 核准後成為成員", async () => {
    const [race] = await m.db.sql<{ id: string }[]>`SELECT id FROM races WHERE team_id = ${T1.id}`;
    const list = json(await say(A, "聯賽"));
    expect(list).toContain("申請加入");
    expect(list).not.toContain("第二隊聯賽");
    expect(json(await press(A, `a=join&r=${race.id}`))).toContain("已送出");
    expect(json(await press(A, `a=join&r=${race.id}`))).toContain("審核中");
    const pending = await m.memberships.listPendingRequests(T1.id);
    expect(pending).toHaveLength(1);
    expect(await m.memberships.listPendingRequests(T2.id)).toHaveLength(0);
    // 其他隊伍不能審核
    expect(await m.memberships.decideRequest(T2.id, race.id, pending[0].player_id, true)).toBeNull();
    const decision = await m.memberships.decideRequest(T1.id, race.id, pending[0].player_id, true);
    expect(decision).toMatchObject({ raceName: "測試聯賽", lineUserId: A });
    expect(await m.memberships.decideRequest(T1.id, race.id, pending[0].player_id, true)).toBeNull();
    expect(json(await press(A, `a=join&r=${race.id}`))).toContain("已經是");
  });

  it("比賽通知 → 按參加 → 名單更新；非成員不能回覆", async () => {
    await enroll(B, "林大偉", "");

    const results = await m.notify.notifyToday(new Date(), T1.id);
    expect(results[0]).toMatchObject({ status: "sent", recipients: 1 });
    const pushed = m.line.simLog().filter((e) => e.userId === A && e.kind === "multicast");
    expect(pushed).toHaveLength(1);
    expect(pushed[0].teamId).toBe(T1.id);
    expect(json(pushed[0].messages)).toContain("a=rsvp");
    expect(json(pushed[0].messages)).toContain("陪練隊"); // 通知內容有對手
    // 重複觸發不會重送
    expect((await m.notify.notifyToday(new Date(), T1.id))[0].status).toBe("already_sent");

    const [event] = await m.db.sql<{ id: string }[]>`SELECT id FROM race_events WHERE team_id = ${T1.id}`;
    const reply = await press(A, `a=rsvp&e=${event.id}&s=yes`);
    expect(json(reply)).toContain("已登記參加");
    expect(json(await press(B, `a=rsvp&e=${event.id}&s=yes`))).toContain("不是「測試聯賽」的成員");
    expect(json(await say(A, "場次"))).toContain("你的回覆：參加");
  });

  it("改姓名、綽號後，參加回覆不變，名單顯示新名稱（以 player id 關聯）", async () => {
    const [event] = await m.db.sql<{ id: string }[]>`SELECT id FROM race_events WHERE team_id = ${T1.id}`;
    const before = await find(A);
    await (await import("./accounts")).registerAccount(A, "王小明", "飛鏢王", "");
    const after = await find(A);
    expect(after?.id).toBe(before?.id);
    expect(after).toMatchObject({ name: "王小明", nickname: "飛鏢王" });
    const [entry] = await m.db.sql<{ status: string }[]>`SELECT status FROM entries WHERE event_id = ${event.id} AND player_id = ${after!.id}`;
    expect(entry.status).toBe("yes");
    const events = await import("./events");
    const [open] = await events.listOpenEvents(T1.id);
    expect(open.yes).toEqual(["王小明（飛鏢王）"]);
    expect(json(await say(A, "場次"))).toContain("你的回覆：參加");
    // 後台改名也一樣
    await m.db.sql`UPDATE players SET name = '王大明', nickname = '' WHERE id = ${after!.id}`;
    expect((await events.listOpenEvents(T1.id))[0].yes).toEqual(["王大明"]);
  });

  it("截止後按鈕與 API 都回覆已過期，不會寫入", async () => {
    const [event] = await m.db.sql<{ id: string }[]>`SELECT id FROM race_events WHERE team_id = ${T1.id}`;
    await m.db.sql`UPDATE race_events SET deadline_at = now() - interval '1 second' WHERE id = ${event.id}`;
    const reply = json(await press(A, `a=rsvp&e=${event.id}&s=no`));
    expect(reply).toContain("已過期");
    const api = await m.rsvp.respondToEvent(A, event.id, "yes", "api");
    expect(api.kind).toBe("expired");
    if (api.kind === "expired") expect(m.rsvp.expiredText(api.event, "yes")).toContain("當天賽事加入失敗");
    const [row] = await m.db.sql<{ status: string; closed: boolean; roster: import("./db").Roster; player_id: string }[]>`
      SELECT en.status, en.player_id, e.closed_at IS NOT NULL AS closed, e.roster FROM entries en JOIN race_events e ON e.id = en.event_id`;
    expect(row).toMatchObject({ status: "yes", closed: true });
    // 快照以 player id 記錄
    expect(row.roster.members).toEqual([{ id: String(row.player_id), label: "王大明", status: "yes" }]);

    // 截止後改名：封存的名單顯示新名稱，回覆不變
    await m.db.sql`UPDATE players SET nickname = '大明哥' WHERE id = ${row.player_id}`;
    const events = await import("./events");
    const [closed] = await events.listClosedEvents(T1.id);
    expect(closed).toMatchObject({ yes: ["王大明（大明哥）"], no: [], pending: [] });
    // 其他隊伍看不到
    expect(await events.listClosedEvents(T2.id)).toEqual([]);
  });

  it("成員介紹：列出姓名、綽號、備註與出賽場次，不洩漏 LINE ID 與 LINE 名稱", async () => {
    await m.db.sql`UPDATE players SET note = '慣用 22g 鏢', line_display_name = 'SecretLineName' WHERE line_user_id = ${A}`;
    const list = json(await say(A, "成員"));
    expect(list).toContain("王大明（大明哥）");
    expect(list).toContain("慣用 22g 鏢");
    expect(list).toContain("出賽 1 場");
    expect(list).not.toContain("Utest");
    expect(list).not.toContain("SecretLineName");

    const [{ id }] = await m.db.sql<{ id: string }[]>`SELECT id FROM players WHERE line_user_id = ${A}`;
    const card = json(await press(A, `a=member&p=${id}`));
    expect(card).toContain("參加過的場次");
    expect(card).toContain("測試聯賽");
    expect(card).not.toContain("Utest");
    expect(card).not.toContain("SecretLineName");
    expect(json(await press(A, "a=member&p=999999"))).toContain("找不到這位成員");
    // 未註冊的人看不到
    expect(json(await say("Utest0000000000000000000000000000zz", "成員"))).toContain("飛鏢聯賽管理員");
  });

  it("退出聯賽需要確認", async () => {
    const [race] = await m.db.sql<{ id: string }[]>`SELECT id FROM races WHERE team_id = ${T1.id}`;
    expect(json(await press(A, `a=leave&r=${race.id}`))).toContain("確定退出");
    expect(json(await press(A, `a=leave_yes&r=${race.id}`))).toContain("已退出");
    expect(json(await say(A, "我的資料"))).toContain("尚未加入任何聯賽");
  });

  it("封鎖 Bot 後不再推播", async () => {
    await handle(T1, evt(A, { type: "unfollow" }));
    expect((await find(A))?.line_followed).toBe(false);
  });

  it("不處理群組訊息、不認得的 postback", async () => {
    expect(await handle(T1, { type: "message", source: { type: "group", groupId: "C1" }, message: { type: "text", text: "聯賽" } })).toEqual([]);
    expect(json(await press(A, "a=rsvp&e=abc&s=maybe"))).toContain("排賽助理");
  });

  it("多隊伍：資料互相隔離，其他隊伍只看得到成員資料、看不到出賽名單", async () => {
    expect(json(await enroll(B2, "第二隊隊長", "XX", T2))).toContain("綁定完成");
    expect(await find(B2, T1)).toBeNull();
    expect(json(await say(B2, "聯賽", T1))).toContain("飛鏢聯賽管理員");

    // 第二隊 Bot 只看到第二隊的聯賽，不能回覆第一隊的場次
    expect(json(await say(B2, "聯賽", T2))).toContain("第二隊聯賽");
    expect(json(await say(B2, "聯賽", T2))).not.toContain("測試聯賽");
    const [t1event] = await m.db.sql<{ id: string }[]>`SELECT id FROM race_events WHERE team_id = ${T1.id}`;
    expect(json(await press(B2, `a=rsvp&e=${t1event.id}&s=yes`, T2))).toContain("找不到");

    // 成員介紹：本隊名冊加上「其他隊伍」
    const own = json(await say(B2, "成員", T2));
    expect(own).toContain("第二隊隊長（XX）");
    expect(own).not.toContain("王大明");
    expect(own).toContain(`a=team&t=${T1.id}`);

    // 看第一隊：有成員資料，沒有任何場次清單
    const other = json(await press(B2, `a=team&t=${T1.id}`, T2));
    expect(other).toContain("王大明（大明哥）");
    expect(other).toContain("慣用 22g 鏢");
    expect(other).not.toContain("Utest");
    const [{ id }] = await m.db.sql<{ id: string }[]>`SELECT id FROM players WHERE team_id = ${T1.id} AND line_user_id = ${A}`;
    const card = json(await press(B2, `a=member&p=${id}`, T2));
    expect(card).toContain("王大明");
    expect(card).not.toContain("參加過的場次");
    expect(card).not.toContain("已報名");
    expect(card).not.toContain("測試聯賽 ");
    // 本隊的人看同一張卡片才有場次
    expect(json(await press(A, `a=member&p=${id}`))).toContain("參加過的場次");
  });

  it("隊伍帳號：登入、重複帳號、LINE 金鑰加密存放", async () => {
    expect(await m.teams.verifyLogin("team2", "password-2")).toMatchObject({ id: T2.id, name: "第二隊" });
    expect(await m.teams.verifyLogin("TEAM2", "wrong-pass")).toBeNull();
    expect(await m.teams.verifyLogin("nobody", "password-2")).toBeNull();
    expect(await m.teams.createTeam("重複", "team2", "password-x")).toEqual({ error: "這個帳號已被使用" });

    await m.teams.saveLineSettings(T2.id, { secret: "0123456789abcdef0123456789abcdef", token: "tok-" + "x".repeat(60) });
    const [row] = await m.db.sql<{ line_secret_enc: string; line_token_enc: string }[]>`
      SELECT line_secret_enc, line_token_enc FROM teams WHERE id = ${T2.id}`;
    expect(row.line_secret_enc).not.toContain("0123456789abcdef");
    expect(row.line_token_enc).not.toContain("xxxx");
    const channel = await m.teams.getLineChannel(T2.id);
    expect(channel).toMatchObject({ secret: "0123456789abcdef0123456789abcdef", token: "tok-" + "x".repeat(60), webhookUrl: null });
    // 留空不變更
    await m.teams.saveLineSettings(T2.id, { secret: "", token: "", webhookUrl: "https://example.com/hook" });
    expect(await m.teams.getLineChannel(T2.id)).toMatchObject({ secret: "0123456789abcdef0123456789abcdef", webhookUrl: "https://example.com/hook" });
    // 同一個官方帳號不能給兩隊用
    expect(await m.teams.findChannelOwner(T1.id, { secret: "0123456789abcdef0123456789abcdef" })).toBe("「第二隊」");
    expect(await m.teams.findChannelOwner(T1.id, { token: "tok-" + "x".repeat(60) })).toBe("「第二隊」");
    expect(await m.teams.findChannelOwner(T1.id, { secret: "f".repeat(32), token: "" })).toBeNull();
    expect(await m.teams.findChannelOwner(T2.id, { secret: "0123456789abcdef0123456789abcdef" })).toBeNull(); // 本隊重新儲存
  });

  it("升級：舊版文字快照轉成 player id（改名後也對得上）", async () => {
    const [p1] = await m.db.sql<{ id: string }[]>`INSERT INTO players (team_id, name, nickname) VALUES (${T1.id}, '舊甲', '') RETURNING id`;
    const [p2] = await m.db.sql<{ id: string }[]>`INSERT INTO players (team_id, name, nickname) VALUES (${T1.id}, '舊乙', '阿乙') RETURNING id`;
    const [race] = await m.db.sql<{ id: string }[]>`SELECT id FROM races WHERE team_id = ${T1.id}`;
    const old = { race_name: "測試聯賽", note: "", yes: ["舊甲", "已刪除的人"], no: [], pending: ["舊乙（阿乙）"] };
    const [event] = await m.db.sql<{ id: string }[]>`
      INSERT INTO race_events (team_id, race_id, event_date, signup_token, roster_token, start_time, deadline_at, closed_at, roster)
      VALUES (${T1.id}, ${race.id}, '2020-01-02', 'old-s', 'old-r', '20:00', now(), now(), ${m.db.sql.json(old)})
      RETURNING id`;
    await m.db.sql`INSERT INTO entries (event_id, player_id, status) VALUES (${event.id}, ${p1.id}, 'yes')`;
    // 升級前已改名
    await m.db.sql`UPDATE players SET nickname = '甲哥' WHERE id = ${p1.id}`;

    const { convertRosterSnapshots } = await import("../../scripts/roster-snapshots.mjs");
    expect(await convertRosterSnapshots(m.db.sql)).toBe(1);
    expect(await convertRosterSnapshots(m.db.sql)).toBe(0); // 可重複執行

    const [row] = await m.db.sql<{ roster: import("./db").Roster }[]>`SELECT roster FROM race_events WHERE id = ${event.id}`;
    expect(row.roster.members).toEqual([
      { id: String(p1.id), label: "舊甲（甲哥）", status: "yes" },
      { id: null, label: "已刪除的人", status: "yes" },
      { id: String(p2.id), label: "舊乙（阿乙）", status: null },
    ]);
    await m.db.sql`UPDATE players SET name = '新乙' WHERE id = ${p2.id}`;
    const view = (await (await import("./events")).listClosedEvents(T1.id)).find((e) => e.id === event.id);
    expect(view).toMatchObject({ yes: ["舊甲（甲哥）", "已刪除的人"], pending: ["新乙（阿乙）"] });
  });
});

describe("主隊：飛鏢聯賽管理員選隊 → 主隊確認 → 加主隊官方帳號好友自動綁定", () => {
  type SysMods = {
    sys: typeof import("./bot/system-handler");
    system: typeof import("./system");
    accounts: typeof import("./accounts");
  };
  let s: SysMods;
  const P = "Ureg0000000000000000000000000000001"; // 玩家在註冊官方帳號的 userId
  const Q = "Ureg0000000000000000000000000000002";
  const ADMIN = "Uadm0000000000000000000000000000001";
  const P_T2 = "Ut2p0000000000000000000000000000001"; // 同一位玩家在第二隊官方帳號的 userId

  async function sysHandle(kind: "register", e: import("./bot/handler").LineEvent) {
    return s.sys.handleSystemEvent(kind, await s.system.getSystemChannel(kind), e);
  }
  const reg = (userId: string, text: string) => sysHandle("register", evt(userId, { type: "message", message: { type: "text", text } }));
  const regPress = (userId: string, data: string) => sysHandle("register", evt(userId, { type: "postback", postback: { data } }));
  const adminSay = (userId: string, text: string) => sysHandle("register", evt(userId, { type: "message", message: { type: "text", text } }));
  const account = async (userId: string) => (await s.accounts.findAccount(userId))!;

  beforeAll(async () => {
    s = {
      sys: await import("./bot/system-handler"),
      system: await import("./system"),
      accounts: await import("./accounts"),
    };
  });

  it("隊伍官方帳號的陌生人被引導到飛鏢聯賽管理員（附加好友連結）", async () => {
    await s.system.saveSystemChannel("register", { secret: "0".repeat(32), token: "", webhookUrl: "" });
    await s.system.setBasicId("register", "@717test");
    const stranger = "Unew0000000000000000000000000000001";
    const reply = json(await handle(T2, evt(stranger, { type: "follow" })));
    expect(reply).toContain("飛鏢聯賽管理員");
    expect(reply).toContain("line.me/R/ti/p/%40717test");
    expect(await find(stranger, T2)).toBeNull();
    // 記成本隊官方帳號尚未綁定的好友
    expect((await s.accounts.listUnboundFriends(T2.id)).map((f) => f.line_user_id)).toContain(stranger);
  });

  it("系統管理員在同一個系統官方帳號以綁定碼登記，一般玩家看不到管理指令", async () => {
    expect(json(await adminSay(ADMIN, "待確認申請"))).not.toContain("入隊申請");
    expect(json(await adminSay(ADMIN, "綁定 WRONGCODE"))).toContain("管理員綁定碼不正確");
    const code = await s.system.getAdminBindCode();
    expect(json(await adminSay(ADMIN, `綁定 ${code}`))).toContain("已登記為系統管理員");
    expect(json(await adminSay(ADMIN, "待確認申請"))).toContain("目前沒有待確認");
    expect(json(await adminSay(ADMIN, "隊伍狀況"))).toContain("第二隊");
    // 管理員也可以當一般玩家使用
    expect(json(await adminSay(ADMIN, "隊伍"))).toContain("請先完成註冊");
  });

  it("註冊 → 隊伍清單 → 只能申請一隊 → 可撤回再改申請", async () => {
    expect(json(await sysHandle("register", evt(P, { type: "follow" })))).toContain("開始註冊");
    expect(json(await reg(P, "隊伍"))).toContain("請先完成註冊");
    await reg(P, "註冊");
    await reg(P, "王小明");
    expect(json(await reg(P, "小明"))).toContain("註冊完成");

    const list = json(await reg(P, "隊伍"));
    expect(list).toContain(T1.name);
    expect(list).toContain("第二隊");

    expect(json(await regPress(P, `a=apply&t=${T1.id}`))).toContain("已送出申請");
    expect(json(await regPress(P, `a=apply&t=${T2.id}`))).toContain("正在等待主隊確認");
    expect(json(await reg(P, "隊伍"))).toContain("正在等待主隊確認");
    expect(json(await reg(P, "我的狀態"))).toContain("等待主隊確認");

    expect(json(await regPress(P, "a=cancel_apply"))).toContain("確定撤回");
    expect(json(await regPress(P, "a=cancel_yes"))).toContain("已撤回");

    m.line.simLog().length = 0;
    expect(json(await regPress(P, `a=apply&t=${T2.id}`))).toContain("已送出申請");
    // 系統管理員收到推播
    const pushed = m.line.simLog().filter((e) => e.teamId === "register" && e.userId === ADMIN && e.kind === "multicast");
    expect(json(pushed)).toContain("王小明（小明）");
    expect(json(pushed)).toContain("第二隊");
    expect(await s.accounts.countPendingApplications(T2.id)).toBe(1);
  });

  it("主隊核准 → 飛鏢聯賽管理員傳送主隊官方帳號 → 同名無法確定時由管理員在後台綁定", async () => {
    await m.db.sql`UPDATE accounts SET line_display_name = '小明LINE' WHERE line_user_id = ${P}`;
    const [app] = await s.accounts.listTeamApplications(T2.id, ["pending"]);
    // 別隊不能審核
    expect(await s.accounts.decideApplication(T1.id, app.id, true)).toBeNull();
    const decision = (await s.accounts.decideApplication(T2.id, app.id, true))!;
    expect(decision).toMatchObject({ approved: true, bound: false, accountLineUserId: P });
    expect(await s.accounts.decideApplication(T2.id, app.id, true)).toBeNull(); // 已處理

    // 飛鏢聯賽管理員推播主隊官方帳號的加好友按鈕
    m.line.simLog().length = 0;
    const invite = await import("./invite");
    expect(await invite.sendTeamInvite(T2.id, T2.name, decision)).toContain("已由飛鏢聯賽管理員傳送");
    const pushed = m.line.simLog().filter((e) => e.teamId === "register" && e.userId === P && e.kind === "push");
    expect(json(pushed)).toContain("已核准你加入");
    expect(json(pushed)).toContain("line.me/R/ti/p/%40team");

    expect(json(await regPress(P, `a=apply&t=${T1.id}`))).toContain("每個人只能有一個主隊");
    const status = json(await reg(P, "我的狀態"));
    expect(status).toContain("加入主隊官方帳號");
    expect(status).not.toContain("綁定碼");

    // 另一位同名的好友也在主隊官方帳號 → 無法確定是誰，不自動綁定
    const other = "Uoth0000000000000000000000000000001";
    await s.accounts.recordFriend(T2.id, other, "小明LINE");
    await s.accounts.recordFriend(T2.id, P_T2, "小明LINE");
    expect(json(await handle(T2, evt(P_T2, { type: "follow" })))).toContain("飛鏢聯賽管理員");
    expect(await find(P_T2, T2)).toBeNull();
    expect(json(await say(P_T2, "綁定 ABCDEF", T2))).toContain("飛鏢聯賽管理員"); // 綁定碼已不使用

    // 隊伍管理員在後台選擇
    expect(await s.accounts.bindPlayerLine(T1.id, decision.playerId!, P_T2)).toBe(false); // 別隊不行
    expect(await s.accounts.bindPlayerLine(T2.id, decision.playerId!, P_T2)).toBe(true);
    expect(await s.accounts.bindPlayerLine(T2.id, decision.playerId!, other)).toBe(false); // 已綁定
    const player = (await find(P_T2, T2))!;
    expect(player).toMatchObject({ id: decision.playerId, name: "王小明", nickname: "小明", line_display_name: "小明LINE" });
    expect((await s.accounts.listUnboundFriends(T2.id)).map((f) => f.line_user_id)).not.toContain(P_T2);

    // 綁錯可以解除再重綁
    expect(await s.accounts.unbindPlayerLine(T2.id, player.id)).toBe(true);
    expect(await find(P_T2, T2)).toBeNull();
    expect((await s.accounts.listUnboundFriends(T2.id)).map((f) => f.line_user_id)).toContain(P_T2);
    expect(await s.accounts.bindPlayerLine(T2.id, player.id, P_T2)).toBe(true);

    // 綁定後就是一般隊員：可以申請聯賽
    expect(json(await say(P_T2, "聯賽", T2))).toContain("第二隊聯賽");
    expect(json(await reg(P, "我的狀態"))).toContain("已完成綁定");

    // 改註冊資料時，隊上的名稱一起更新
    await reg(P, "修改資料");
    await reg(P, "王大明");
    await reg(P, "大明");
    expect(await find(P_T2, T2)).toMatchObject({ name: "王大明", nickname: "大明" });
  });

  it("被移出隊伍後才能申請別隊；資料庫保證同時只有一個主隊", async () => {
    const player = (await find(P_T2, T2))!;
    const [race] = await m.db.sql<{ id: string }[]>`SELECT id FROM races WHERE team_id = ${T2.id}`;
    await m.db.sql`INSERT INTO race_players (race_id, player_id) VALUES (${race.id}, ${player.id})`;

    expect(await s.accounts.removeFromTeam(T1.id, player.id)).toBe(false); // 別隊不能移
    expect(await s.accounts.removeFromTeam(T2.id, player.id)).toBe(true);
    expect(await find(P_T2, T2)).toBeNull();
    const [{ n }] = await m.db.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM race_players WHERE player_id = ${player.id}`;
    expect(n).toBe(0);
    expect(json(await reg(P, "我的狀態"))).toContain("已移出隊伍");

    expect(json(await regPress(P, `a=apply&t=${T1.id}`))).toContain("已送出申請");
    const acc = await account(P);
    await expect(
      m.db.sql`INSERT INTO team_applications (account_id, team_id) VALUES (${acc.id}, ${T2.id})`,
    ).rejects.toThrow();
  });

  it("核准前已是主隊官方帳號好友：核准時用 LINE 名稱自動綁定", async () => {
    const P_T1 = "Ut1p0000000000000000000000000000001";
    await s.accounts.recordFriend(T1.id, P_T1, "小明LINE");
    const [app] = await s.accounts.listTeamApplications(T1.id, ["pending"]);
    const decision = (await s.accounts.decideApplication(T1.id, app.id, true))!;
    expect(decision.bound).toBe(true);
    expect(await find(P_T1, T1)).toMatchObject({ id: decision.playerId, name: "王大明" });
    expect(json(await say(P_T1, "我的資料", T1))).toContain("王大明");
  });

  it("婉拒與刪除成員都會釋放主隊名額", async () => {
    await reg(Q, "註冊");
    await reg(Q, "陳小華");
    await reg(Q, "略過");
    await regPress(Q, `a=apply&t=${T2.id}`);
    const [app] = await s.accounts.listTeamApplications(T2.id, ["pending"]);
    expect(await s.accounts.decideApplication(T2.id, app.id, false)).toMatchObject({ approved: false });
    expect(json(await reg(Q, "我的狀態"))).toContain("主隊婉拒");

    await regPress(Q, `a=apply&t=${T2.id}`);
    const [again] = await s.accounts.listTeamApplications(T2.id, ["pending"]);
    const d = (await s.accounts.decideApplication(T2.id, again.id, true))!;
    // 加好友時 LINE 名稱相符且唯一 → 自動綁定
    const Q_T2 = "Ut2q0000000000000000000000000000001";
    await m.db.sql`UPDATE accounts SET line_display_name = '小華' WHERE line_user_id = ${Q}`;
    await s.accounts.recordFriend(T2.id, Q_T2, "小華");
    expect(json(await say(Q_T2, "場次", T2))).toContain("綁定完成");
    expect(await find(Q_T2, T2)).toMatchObject({ id: d.playerId, name: "陳小華" });
    await s.accounts.endApplicationForPlayer(T2.id, d.playerId!);
    await m.db.sql`DELETE FROM players WHERE id = ${d.playerId}`;
    expect(json(await regPress(Q, `a=apply&t=${T1.id}`))).toContain("已送出申請");
  });
});

describe("共用聯賽、各隊登記時間、出賽安排", () => {
  it("待開賽才能參加、退出與修改項目；已開賽的聯賽都不行", async () => {
    const lg = await import("./leagues");
    const leagueId = await lg.createLeague({ name: "官方盃", weekdays: [1, 3], startTime: "20:00", note: "" });
    expect((await lg.getLeague(leagueId))?.status).toBe("pending");
    expect(await lg.listLeagueTeams(leagueId)).toEqual([]);
    const raceId = (await lg.joinLeague(T1.id, leagueId))!;
    const [race] = await m.db.sql<{ name: string; start_time: string }[]>`SELECT name, start_time FROM races WHERE id = ${raceId}`;
    expect(race).toEqual({ name: "官方盃", start_time: "20:00" });
    const itemId = await lg.addItem(leagueId, await oneGame("501", 1)).then(async () => (await lg.listItems(leagueId))[0].id);

    await m.db.sql`UPDATE leagues SET status = 'active', format = 'single' WHERE id = ${leagueId}`;
    expect(await lg.joinLeague(T2.id, leagueId)).toBeNull();
    expect(await lg.leaveLeague(T1.id, raceId)).toBe(false);
    await expect(lg.addItem(leagueId, await oneGame("701", 1))).rejects.toThrow("已開賽");
    await expect(lg.deleteItem(leagueId, itemId)).rejects.toThrow("已開賽");

    await m.db.sql`UPDATE leagues SET status = 'pending', format = NULL WHERE id = ${leagueId}`;
    expect(await lg.leaveLeague(T1.id, raceId)).toBe(true);
    expect(await lg.deleteLeague(leagueId)).toBeNull();
  });

  it("聯賽資訊共用、登記時間各隊自訂、排人並透過本隊 LINE 傳送", async () => {
    const lg = await import("./leagues");
    const entries = await import("./entries");
    const weekday = new Date(Date.now() + 8 * 3600_000).getUTCDay();

    const leagueId = await lg.createLeague({ name: "共用盃", weekdays: [weekday], startTime: "23:59", note: "" });
    const r1 = (await lg.joinLeague(T1.id, leagueId))!;
    const r2 = (await lg.joinLeague(T2.id, leagueId))!;
    expect(await lg.joinLeague(T2.id, leagueId)).toBe(r2); // 重複參加不會多一列
    await lg.addItem(leagueId, await oneGame("501", 1));
    await lg.addItem(leagueId, await oneGame("Cricket", 2));
    const items = await lg.listItems(leagueId);
    expect(items.map((i) => i.name)).toEqual(["501", "Cricket"]); // 名稱沿用比賽項目清單

    // 修改聯賽資訊 → 兩隊一起生效
    expect(await lg.updateLeague(leagueId, { name: "共用盃 2", weekdays: [weekday], startTime: "23:59", note: "台北" })).toBeNull();
    const synced = await m.db.sql<{ name: string; note: string }[]>`SELECT name, note FROM races WHERE league_id = ${leagueId}`;
    expect(synced).toEqual([{ name: "共用盃 2", note: "台北" }, { name: "共用盃 2", note: "台北" }]);

    // 開賽前沒有賽程，不會通知
    expect((await m.notify.notifyToday(new Date(), T1.id)).some((r) => r.race === "共用盃 2")).toBe(false);
    const life = await import("./league-lifecycle");
    expect(await life.startLeague(leagueId, { format: "single", startDate: taipeiToday(), skipDates: [] })).toEqual({
      teams: 2, rounds: 1, matches: 1, firstDate: taipeiToday(), lastDate: taipeiToday(),
    });

    // 登記時間各隊自訂：T1 00:00 開始、T2 23:59 開始（還沒到）
    await m.db.sql`UPDATE races SET notify_time = '00:00', signup_deadline = '23:58' WHERE id = ${r1}`;
    await m.db.sql`UPDATE races SET notify_time = '23:59', signup_deadline = NULL WHERE id = ${r2}`;
    const a = (await find(A))!;
    const b = (await find(B))!;
    await m.db.sql`INSERT INTO race_players (race_id, player_id) VALUES (${r1}, ${a.id}), (${r1}, ${b.id})`;
    await m.db.sql`UPDATE players SET line_followed = true WHERE id IN (${a.id}, ${b.id})`;

    // 開賽通知：兩隊各自透過本隊官方帳號通知隊長，訊息不列比賽項目
    const [{ captain }] = await m.db.sql<{ captain: string | null }[]>`SELECT captain_player_id AS captain FROM teams WHERE id = ${T1.id}`;
    await m.db.sql`UPDATE teams SET captain_player_id = ${a.id} WHERE id = ${T1.id}`;
    const before = m.line.simLog().length;
    const started = await (await import("./league-notify")).notifyLeagueStarted(leagueId);
    expect(started.map((p) => p.team_name).sort()).toEqual([T1.name, T2.name].sort());
    const startedLog = m.line.simLog().slice(before).filter((e) => e.kind === "push");
    expect(startedLog.length).toBe(started.reduce((n, p) => n + p.sent.length, 0));
    expect(startedLog.some((e) => e.teamId === T1.id && e.userId === A)).toBe(true);
    for (const e of startedLog) {
      const body = json(e.messages);
      expect(body).toContain("共用盃 2 已開賽");
      expect(body).toContain("本隊第一場");
      expect(body).not.toContain("Cricket");
    }
    await m.db.sql`UPDATE teams SET captain_player_id = ${captain} WHERE id = ${T1.id}`;

    const t2player = await m.db.sql<{ id: string }[]>`
      INSERT INTO players (team_id, name, line_user_id, line_followed) VALUES (${T2.id}, '台中甲', 'Utest0000000000000000000000000000t2', true) RETURNING id`;
    await m.db.sql`INSERT INTO race_players (race_id, player_id) VALUES (${r2}, ${t2player[0].id})`;
    const t2 = (await m.notify.notifyToday(new Date(), T2.id)).find((r) => r.race === "共用盃 2");
    if (new Date(Date.now() + 8 * 3600_000).toISOString().slice(11, 16) < "23:59") expect(t2?.status).toBe("not_yet");
    const t1 = (await m.notify.notifyToday(new Date(), T1.id)).find((r) => r.race === "共用盃 2");
    expect(t1).toMatchObject({ status: "sent", recipients: 2 });

    // 出賽安排：未回覆、回覆不參加的聯賽成員也可以排
    const [event] = await m.db.sql<{ id: string }[]>`SELECT id FROM race_events WHERE race_id = ${r1}`;
    expect(await entries.recordEntry(T1.id, event.id, a.id, "yes", "admin")).toBe("ok");
    expect(await entries.recordEntry(T1.id, event.id, b.id, "no", "admin")).toBe("ok");
    // 可排所有聯賽成員，不論回覆；參加在前、不參加在後，並帶出回覆
    expect((await lg.listCandidates(event.id, r1)).map((c) => [c.id, c.status])).toEqual([[a.id, "yes"], [b.id, "no"]]);
    const [single, doubles] = items;
    await expect(lg.saveLineup(T1.id, event.id, new Map([[`${single.id}:1`, t2player[0].id]]))).rejects.toThrow("不是本隊聯賽成員");
    await expect(lg.saveLineup(T1.id, event.id, new Map([[`${doubles.id}:1`, a.id], [`${doubles.id}:2`, a.id]]))).rejects.toThrow("重複");
    await expect(lg.saveLineup(T2.id, event.id, new Map())).rejects.toThrow("找不到場次"); // 別隊碰不到
    await lg.saveLineup(T1.id, event.id, new Map([[`${single.id}:1`, a.id], [`${doubles.id}:1`, a.id]]));
    expect(await lg.getLineup(event.id)).toHaveLength(2);

    m.line.simLog().length = 0;
    expect(await lg.sendLineup(T1.id, event.id)).toEqual({ sent: 1, unreachable: [] });
    const pushed = m.line.simLog().filter((e) => e.kind === "push");
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ teamId: T1.id, userId: A });
    expect(json(pushed[0].messages)).toContain("出賽安排");
    expect(json(pushed[0].messages)).toContain("你的項目：501、Cricket");

  });
});

describe("圖文選單自動套用", () => {
  it("隊伍：第一次套用、沒變就不動、換 Token 自動重套；系統：管理員綁定後顯示管理員選單", async () => {
    const rm = await import("./richmenu");
    const sys = await import("./system");
    await m.teams.saveLineSettings(T2.id, { token: "t".repeat(60) });
    expect((await rm.ensureTeamRichMenu(T2.id)).status).toBe("applied");
    expect((await rm.ensureTeamRichMenu(T2.id)).status).toBe("unchanged");
    expect(await rm.teamRichMenuStatus(T2.id)).toMatchObject({ applied: true, current: true });
    // 換了新的官方帳號（Token 變了）→ 狀態變成不是最新，下一次自動重新套用
    await m.teams.saveLineSettings(T2.id, { token: "u".repeat(60) });
    expect((await rm.teamRichMenuStatus(T2.id)).current).toBe(false);
    expect((await rm.ensureTeamRichMenu(T2.id)).status).toBe("applied");
    expect((await rm.ensureTeamRichMenu(T2.id, true)).status).toBe("applied"); // 強制重套

    await sys.saveSystemChannel("register", { secret: "0".repeat(32), token: "s".repeat(60), webhookUrl: "" });
    expect((await rm.ensureSystemRichMenu()).status).toBe("applied");
    expect((await rm.ensureSystemRichMenu()).status).toBe("unchanged");
    expect((await rm.systemRichMenuStatus()).current).toBe(true);
    // 每日例行檢查不會出錯
    await rm.ensureAllRichMenus();
  });
});

describe("V4：隊長、開賽、排賽交換、當日賽事、歷史賽事", () => {
  const CAP1 = "Ucap1" + "0".repeat(28);
  const VICE1 = "Uvic1" + "0".repeat(28);
  const CAP2 = "Ucap2" + "0".repeat(28);
  let C1: Team;
  let C2: Team;
  let leagueId: string;
  let items: import("./leagues").LeagueItem[];
  let match: import("./matches").Match;
  const ids: Record<string, string> = {};
  type V4 = {
    lg: typeof import("./leagues");
    life: typeof import("./league-lifecycle");
    day: typeof import("./match-day");
    mt: typeof import("./matches");
    mn: typeof import("./match-notify");
    of: typeof import("./officers");
    acc: typeof import("./accounts");
    flow: typeof import("./application-flow");
  };
  let v: V4;
  const reload = async () => (match = (await v.mt.getMatch(match.id))!);
  const pushesTo = (userId: string) => m.line.simLog().filter((e) => e.userId === userId && e.kind === "push");

  async function addPlayer(key: string, team: Team, name: string, lineUserId: string | null) {
    const [p] = await m.db.sql<{ id: string }[]>`
      INSERT INTO players (team_id, name, line_user_id, line_followed) VALUES (${team.id}, ${name}, ${lineUserId}, true) RETURNING id`;
    ids[key] = p.id;
  }

  beforeAll(async () => {
    v = {
      lg: await import("./leagues"),
      life: await import("./league-lifecycle"),
      day: await import("./match-day"),
      mt: await import("./matches"),
      mn: await import("./match-notify"),
      of: await import("./officers"),
      acc: await import("./accounts"),
      flow: await import("./application-flow"),
    };
    const a = await m.teams.createTeam("甲隊", "teama", "password-a");
    const b = await m.teams.createTeam("乙隊", "teamb", "password-b");
    if ("error" in a || "error" in b) throw new Error("建立隊伍失敗");
    C1 = a.team;
    C2 = b.team;
    await addPlayer("cap1", C1, "甲隊長", CAP1);
    await addPlayer("vice1", C1, "甲副隊", VICE1);
    await addPlayer("m1", C1, "甲隊員", null);
    await addPlayer("cap2", C2, "乙隊長", CAP2);
    await addPlayer("m2", C2, "乙隊員", null);
  });

  it("隊長預設為機器人擁有人；可指定隊長、副隊長，必須是本隊成員且不同人", async () => {
    expect(await v.of.listOfficers(C1.id)).toEqual([]);
    expect(await v.of.saveOfficers(C1.id, { captainId: "", viceId: "", ownerLineUserId: "abc" })).toContain("格式");
    expect(await v.of.saveOfficers(C1.id, { captainId: "", viceId: "", ownerLineUserId: CAP1 })).toBeNull();
    expect(await v.of.listOfficers(C1.id)).toMatchObject([{ role: "owner", player_id: ids.cap1, line_user_id: CAP1 }]);

    expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap2, viceId: "", ownerLineUserId: "" })).toContain("本隊成員");
    expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap1, viceId: ids.cap1, ownerLineUserId: "" })).toContain("同一人");
    expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap1, viceId: ids.vice1, ownerLineUserId: "" })).toBeNull();
    expect((await v.of.listOfficers(C1.id)).map((o) => o.role)).toEqual(["captain", "vice"]);
    expect(await v.of.saveOfficers(C2.id, { captainId: ids.cap2, viceId: "", ownerLineUserId: "" })).toBeNull();
    expect(await v.of.saveVenue(C1.id, "甲店", "台北市甲路 1 號")).toBeNull();
    expect(await v.of.saveVenue(C2.id, "乙店", "台中市乙路 2 號")).toBeNull();
  });

  it("入隊申請推播給隊長、副隊長與機器人擁有人，收到的人都能在 LINE 審核，結果通知申請人", async () => {
    const applicant = "Uapp1" + "0".repeat(28);
    const OWNER = "Uown1" + "0".repeat(28);
    const { account } = await v.acc.registerAccount(applicant, "新隊員", "阿新", "");
    await v.acc.applyToTeam(account.id, C1.id);
    const [app] = await v.acc.listTeamApplications(C1.id, ["pending"]);
    // 有隊長時，機器人擁有人一樣收到入隊申請（其他通知仍只給隊長、副隊長）
    expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap1, viceId: ids.vice1, ownerLineUserId: OWNER })).toBeNull();
    expect((await v.of.listOfficers(C1.id)).map((o) => o.role)).toEqual(["captain", "vice"]);
    m.line.simLog().length = 0;
    await v.flow.announceApplication(app, account);
    for (const officer of [CAP1, VICE1, OWNER]) {
      const [sent] = pushesTo(officer);
      expect(sent.teamId).toBe(C1.id); // 走本隊自己的官方帳號
      expect(json(sent.messages)).toContain("新隊員");
      expect(json(sent.messages)).toContain(`a=app_decide&i=${app.id}&s=yes`);
    }

    // 一般隊員與別隊隊長不能審核
    expect(json(await press("Usomebody", `a=app_decide&i=${app.id}&s=yes`, C1))).toContain("只有收到這筆入隊申請通知的人");
    expect(json(await press(CAP2, `a=app_decide&i=${app.id}&s=yes`, C2))).toContain("找不到");

    // 收到通知後才被取消副隊長，仍然可以審核這一筆
    expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap1, viceId: "", ownerLineUserId: "" })).toBeNull();

    m.line.simLog().length = 0;
    expect(json(await press(VICE1, `a=app_decide&i=${app.id}&s=yes`, C1))).toContain("已核准");
    expect(json(pushesTo(applicant))).toContain("已核准你加入");
    expect(pushesTo(applicant)[0].teamId).toBe("register"); // 由飛鏢聯賽管理員通知結果
    const again = json(await press(CAP1, `a=app_decide&i=${app.id}&s=no`, C1));
    expect(again).toContain("已處理過");
    expect(again).toContain("收到通知的 甲副隊");
    expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap1, viceId: ids.vice1, ownerLineUserId: "" })).toBeNull();
  });

  it("聯賽申請推播給隊長、副隊長與機器人擁有人，其中一人在 LINE 核准即可，結果由本隊官方帳號通知申請人", async () => {
    const JOINER = "Ujoin" + "0".repeat(28);
    const OWNER = "Uown2" + "0".repeat(28);
    const lid = await v.lg.createLeague({ name: "申請測試盃", weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: "20:00", note: "" });
    const raceId = (await v.lg.joinLeague(C1.id, lid))!;
    await addPlayer("joiner", C1, "甲新人", JOINER);
    expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap1, viceId: ids.vice1, ownerLineUserId: OWNER })).toBeNull();
    try {
      m.line.simLog().length = 0;
      const reply = json(await press(JOINER, `a=join&r=${raceId}`, C1));
      expect(reply).toContain("已送出");
      expect(reply).toContain("隊長、副隊長確認後");
      for (const officer of [CAP1, VICE1, OWNER]) {
        const [sent] = pushesTo(officer);
        expect(sent.teamId).toBe(C1.id);
        expect(json(sent.messages)).toContain("聯賽申請・請確認");
        expect(json(sent.messages)).toContain(`a=join_decide&r=${raceId}&p=${ids.joiner}&s=yes`);
      }
      // 申請人自己、別隊隊長不能審核
      expect(json(await press(JOINER, `a=join_decide&r=${raceId}&p=${ids.joiner}&s=yes`, C1))).toContain("只有收到這筆聯賽申請通知的人");
      expect(json(await press(CAP2, `a=join_decide&r=${raceId}&p=${ids.joiner}&s=yes`, C2))).toContain("找不到");

      // 收到通知後才被取消副隊長，仍然可以審核這一筆
      expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap1, viceId: "", ownerLineUserId: OWNER })).toBeNull();
      m.line.simLog().length = 0;
      expect(json(await press(VICE1, `a=join_decide&r=${raceId}&p=${ids.joiner}&s=yes`, C1))).toContain("已核准 甲新人 加入「申請測試盃」");
      const [notice] = pushesTo(JOINER);
      expect(notice.teamId).toBe(C1.id);
      expect(json(notice.messages)).toContain("已核准加入");
      const [{ n }] = await m.db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM race_players WHERE race_id = ${raceId} AND player_id = ${ids.joiner}`;
      expect(n).toBe(1);
      // 另一人晚一步按：顯示已處理與處理人
      const again = json(await press(OWNER, `a=join_decide&r=${raceId}&p=${ids.joiner}&s=no`, C1));
      expect(again).toContain("已處理過");
      expect(again).toContain("收到通知的 甲副隊");

      // 主控台處理（婉拒）也走同一套，並通知申請人
      await m.db.sql`DELETE FROM race_players WHERE race_id = ${raceId} AND player_id = ${ids.joiner}`;
      expect(json(await press(JOINER, `a=join&r=${raceId}`, C1))).toContain("已送出");
      m.line.simLog().length = 0;
      const flow = await import("./join-flow");
      expect(await flow.decideJoinAndNotify(C1.id, raceId, ids.joiner, false, "主控台")).toMatchObject({ kind: "decided", note: "已透過 LINE 通知對方" });
      expect(json(pushesTo(JOINER))).toContain("未通過");
      expect(json(await press(CAP1, `a=join_decide&r=${raceId}&p=${ids.joiner}&s=yes`, C1))).toContain("已婉拒（主控台）");
    } finally {
      expect(await v.of.saveOfficers(C1.id, { captainId: ids.cap1, viceId: ids.vice1, ownerLineUserId: "" })).toBeNull();
      await m.db.sql`DELETE FROM leagues WHERE id = ${lid}`;
      await m.db.sql`DELETE FROM players WHERE id = ${ids.joiner}`;
    }
  });

  it("開賽：固定賽程，之後不能加入、退出、重新開賽或修改", async () => {
    leagueId = await v.lg.createLeague({ name: "V4 盃", weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: "23:59", note: "" });
    const start = () => v.life.startLeague(leagueId, { format: "double", startDate: taipeiToday(), skipDates: [] });
    const r1 = (await v.lg.joinLeague(C1.id, leagueId))!;
    await expect(start()).rejects.toThrow("比賽項目");
    await v.lg.addItem(leagueId, await oneGame("501", 1));
    await v.lg.addItem(leagueId, await oneGame("Cricket", 2));
    items = await v.lg.listItems(leagueId);
    await expect(start()).rejects.toThrow("至少要有 2 隊");
    const r2 = (await v.lg.joinLeague(C2.id, leagueId))!;
    await m.db.sql`UPDATE races SET notify_time = '00:00', signup_deadline = '23:58' WHERE id IN (${r1}, ${r2})`;
    await m.db.sql`
      INSERT INTO race_players (race_id, player_id) VALUES
        (${r1}, ${ids.cap1}), (${r1}, ${ids.vice1}), (${r1}, ${ids.m1}), (${r2}, ${ids.cap2}), (${r2}, ${ids.m2})`;

    expect(await start()).toMatchObject({ teams: 2, rounds: 2, matches: 2 });
    const matches = await v.mt.listLeagueMatches(leagueId);
    expect(matches[0].home_team_id).toBe(matches[1].away_team_id); // 主客互換
    for (const x of matches) expect(x.venue_address).toBe(x.home_team_id === C1.id ? "台北市甲路 1 號" : "台中市乙路 2 號");
    [match] = matches;

    await expect(start()).rejects.toThrow("已經開賽");
    expect(await v.lg.joinLeague(T1.id, leagueId)).toBeNull();
    expect(await v.lg.leaveLeague(C1.id, r1)).toBe(false);
    await expect(m.db.sql`UPDATE league_matches SET home_team_id = away_team_id, away_team_id = home_team_id WHERE id = ${match.id}`).rejects.toThrow();
    await expect(m.db.sql`UPDATE league_rounds SET match_date = match_date + 1 WHERE id = (SELECT round_id FROM league_matches WHERE id = ${match.id})`).rejects.toThrow();

    // 地址用關聯查詢：主店搬家後賽程跟著更新
    const home = match.home_team_id === C1.id ? C1 : C2;
    await v.of.saveVenue(home.id, "新店", "新地址 9 號");
    expect((await reload()).venue_address).toBe("新地址 9 號");
  });

  it("兩隊都送出排賽後才交換，並透過各隊 LINE 傳給雙方隊長、副隊長", async () => {
    const entries = await import("./entries");
    const e1 = await m.notify.openMatchEvent(C1.id, match.id);
    expect(await m.notify.openMatchEvent(C1.id, match.id)).toBe(e1); // 同一場沿用
    const e2 = await m.notify.openMatchEvent(C2.id, match.id);
    for (const p of [ids.cap1, ids.m1]) await entries.recordEntry(C1.id, e1, p, "yes", "admin");
    for (const p of [ids.cap2, ids.m2]) await entries.recordEntry(C2.id, e2, p, "yes", "admin");
    const [single, doubles] = items;

    await expect(v.day.submitLineup(C1.id, e1)).rejects.toThrow("還沒有排");
    await v.lg.saveLineup(C1.id, e1, new Map([[`${single.id}:1`, ids.cap1], [`${doubles.id}:1`, ids.cap1], [`${doubles.id}:2`, ids.m1]]));
    const first = await v.day.submitLineup(C1.id, e1);
    expect(first.exchanged).toBe(false);
    // 對手送出前看不到
    const peek = await v.mt.getMatchDetail(await reload(), C2.id);
    expect(peek.games.flatMap((g) => g.players)).toEqual([]);
    await expect(v.day.recordGame(match.id, C1.id, single.id, C1.id)).rejects.toThrow("兩隊都送出排賽");

    await v.lg.saveLineup(C2.id, e2, new Map([[`${single.id}:1`, ids.m2], [`${doubles.id}:1`, ids.cap2], [`${doubles.id}:2`, ids.m2]]));
    m.line.simLog().length = 0;
    const change = await v.day.submitLineup(C2.id, e2);
    expect(change.exchanged).toBe(true);
    await v.mn.notifyChange(change);
    for (const [user, team] of [[CAP1, C1], [VICE1, C1], [CAP2, C2]] as const) {
      const [sent] = pushesTo(user);
      expect(sent.teamId).toBe(team.id);
      expect(json(sent.messages)).toContain("甲隊員");
      expect(json(sent.messages)).toContain("乙隊員");
      expect(json(sent.messages)).toContain(`/match/${match.sid}/enter?t=${team.id}`);
    }
    expect((await reload()).status).toBe("ready");
    expect(await v.lg.deleteLeague(leagueId)).not.toBeNull(); // 已有排賽就不能刪除聯賽
    await expect(v.lg.saveLineup(C1.id, e1, new Map())).rejects.toThrow("已交換");

    // 還沒登記前，系統管理員可以退回；重新送出後再次交換
    await v.day.returnLineup(match.id, C1.id);
    expect((await reload()).status).toBe("scheduled");
    expect((await v.day.submitLineup(C1.id, e1)).exchanged).toBe(true);
    await reload();
  });

  it("雙方送出後當日名單固定；交換時依等級與讓分設定寫入起始分數，顯示在選手旁", async () => {
    const entries = await import("./entries");
    const hc = await import("./handicap/store");
    const [e1] = await m.db.sql<{ id: string }[]>`SELECT id FROM race_events WHERE match_id = ${match.id} AND team_id = ${C1.id}`;
    // 已交換：參加回覆不能再改（LINE、API、主控台都走 recordEntry）
    expect(await entries.recordEntry(C1.id, e1.id, ids.m1, "no", "admin")).toBe("locked");
    // 聯賽預設不讓分，交換時沒有寫入
    expect(await m.db.sql`SELECT 1 FROM match_handicaps WHERE match_id = ${match.id}`).toHaveLength(0);

    // 單打 501：甲隊長 vs 乙隊員；雙打 Cricket：甲隊長＋甲隊員 vs 乙隊長＋乙隊員
    await m.db.sql`UPDATE players SET level = CASE id WHEN ${ids.cap1} THEN '16.64' WHEN ${ids.m1} THEN '12.2' WHEN ${ids.cap2} THEN '14.8' WHEN ${ids.m2} THEN '10.1' END
      WHERE id IN (${ids.cap1}, ${ids.m1}, ${ids.cap2}, ${ids.m2})`;
    const settings = { enabled: true, ppdStep: 0.01, ppdPoints: 1.7, mprStep: 0.04, mprMarks: 1, markMax: 8, markPoints: 15 };
    expect(await hc.saveLeagueHandicap(leagueId, settings)).toBe(1); // 比賽中的這一場重新計算

    const detail = await v.mt.getMatchDetail(await reload(), C1.id);
    const shown = Object.fromEntries(detail.games.flatMap((g) => g.players.map((p) => [`${g.name}:${p.label}`, p.handicap])));
    expect(shown).toEqual({
      // 標準 PPD：16.64 → Lv.16 均標 29.32；10.1 → Lv.10 低標 20.75，差 8.57 → 857 × 1.7 = 1456 分，501 最低讓到 251
      "501:甲隊長": "501",
      "501:乙隊員": "251",
      // 標準 MPR：3.18、2.51、2.95、2.21 → 差 0、0.67、0.23、0.97 → 0、16、5、24 Mark
      "Cricket:甲隊長": "0 Mark",
      "Cricket:甲隊員": "8 Mark + 120 分",
      "Cricket:乙隊長": "5 Mark",
      "Cricket:乙隊員": "8 Mark + 240 分",
    });

    // 團體賽：Cricket 改為同隊合打一個分數，依兩隊合計差距讓分
    const [cricketItem] = await m.db.sql<{ id: string }[]>`SELECT id FROM league_items WHERE league_id = ${leagueId} AND name = 'Cricket'`;
    expect(await hc.saveLeagueHandicap(leagueId, { ...settings, teamItems: [cricketItem.id] })).toBe(1);
    const teamDetail = await v.mt.getMatchDetail(await reload(), "all");
    const cricketGame = teamDetail.games.find((g) => g.item_id === cricketItem.id)!;
    // 合計 MPR：3.18 + 2.51 = 5.69、2.95 + 2.21 = 5.16，差 0.53 → 13 Mark → 8 Mark + 5 × 15 分，乙隊兩人共用
    expect(v.mt.sideText(cricketGame.players.filter((p) => p.team_id === C1.id))).toBe("甲隊長、甲隊員 - 0 Mark");
    expect(v.mt.sideText(cricketGame.players.filter((p) => p.team_id === C2.id))).toBe("乙隊長、乙隊員 - 8 Mark + 75 分");
    expect(await hc.saveLeagueHandicap(leagueId, { ...settings, teamItems: [] })).toBe(1);

    // 等級缺一位：那一局無法計算，標示原因
    await m.db.sql`UPDATE players SET level = '' WHERE id = ${ids.m2}`;
    await hc.saveLeagueHandicap(leagueId, settings);
    const again = await v.mt.getMatchDetail(await reload(), "all");
    expect(again.games[0].players.map((p) => p.handicap)).toEqual(["有選手未填等級，無法計算", "未填等級"]);

    // 退回排賽時清掉，重新交換時再寫入
    await v.day.returnLineup(match.id, C2.id);
    expect(await m.db.sql`SELECT 1 FROM match_handicaps WHERE match_id = ${match.id}`).toHaveLength(0);
    const [e2] = await m.db.sql<{ id: string }[]>`SELECT id FROM race_events WHERE match_id = ${match.id} AND team_id = ${C2.id}`;
    expect(await entries.recordEntry(C2.id, e2.id, ids.m2, "yes", "admin")).toBe("ok"); // 退回後可以改名單
    await m.db.sql`UPDATE players SET level = '10.1' WHERE id = ${ids.m2}`;
    expect((await v.day.submitLineup(C2.id, e2.id)).exchanged).toBe(true);
    expect(await m.db.sql`SELECT 1 FROM match_handicaps WHERE match_id = ${match.id}`).toHaveLength(6);
    await reload();
  });

  it("簽章連結只對該場、該隊有效", async () => {
    const access = await import("./match-access");
    const url = new URL(access.matchEnterUrl(match.sid, C1.id));
    const k = url.searchParams.get("k")!;
    expect(access.verifyMatchLink(match.sid, C1.id, k)).toBe(true);
    expect(access.verifyMatchLink(match.sid, C2.id, k)).toBe(false);
    expect(access.verifyMatchLink("other", C1.id, k)).toBe(false);
  });

  it("勝敗由單一隊長登記，Award 各隊登記自己上場的隊員", async () => {
    const [single, doubles] = items;
    const home = match.home_team_id;
    const away = match.away_team_id;
    await expect(v.day.recordGame(match.id, away, single.id, away)).rejects.toThrow("對方隊長登記");
    await expect(v.day.recordGame(match.id, T1.id, single.id, home)).rejects.toThrow("不是你的隊伍");
    // 不照順序：先登記第二局
    expect((await v.day.recordGame(match.id, home, doubles.id, C1.id)).uploaded).toBe(false);

    const add = (team: string, itemId: string, playerId: string, code: string, mark = "", times = "1") =>
      v.day.addAward(match.id, team, { itemId, playerId, code, mark, times });
    await add(C1.id, doubles.id, ids.cap1, "LT");
    await add(C1.id, doubles.id, ids.cap1, "LT");
    await add(C1.id, doubles.id, ids.m1, "MARK", "7", "10");
    await add(C2.id, single.id, ids.m2, "TON80 OFF", "", ""); // OFF 不填次數
    for (const bad of ["", "0", "11", "1.5"]) await expect(add(C1.id, doubles.id, ids.m1, "HAT", "", bad)).rejects.toThrow("次數");
    await expect(add(C1.id, doubles.id, ids.m1, "MARK", "7", "11")).rejects.toThrow("次數");
    await expect(add(C1.id, doubles.id, ids.m1, "MARK", "4")).rejects.toThrow("5、6、7、8 或 9");
    await expect(add(C1.id, doubles.id, ids.m1, "MARK")).rejects.toThrow("5、6、7、8 或 9");
    await expect(add(C1.id, doubles.id, ids.m1, "XX")).rejects.toThrow("選擇 Award");
    await expect(add(C1.id, single.id, ids.m1, "HT")).rejects.toThrow("有上場"); // 這局沒上場
    await expect(add(C1.id, single.id, ids.m2, "HT")).rejects.toThrow("有上場"); // 對方的人
    await expect(v.day.returnLineup(match.id, C1.id)).rejects.toThrow("開始登記");

    const detail = await v.mt.getMatchDetail(await reload(), C1.id);
    const game = detail.games.find((g) => g.item_id === doubles.id)!;
    expect(v.mt.summarizeAwards(game.awards, C1.id)).toHaveLength(2); // 兩人各自統計
    expect(json(v.mt.summarizeAwards(game.awards, C1.id))).toContain("LT ×2");
    expect(json(v.mt.summarizeAwards(game.awards, C1.id))).toContain("MARK 7 ×10");
    expect((await v.mt.listAwardTypes()).filter((t) => !t.has_count).map((t) => t.code)).toEqual(["LT OFF", "HT OFF", "TON80 OFF"]);
    await expect(v.day.removeAward(match.id, C2.id, game.awards[0].id)).rejects.toThrow("不是本隊");
  });

  it("送出戰績才上傳並通知雙方；確認後有變更要重新確認；雙方同意後鎖定", async () => {
    const [single] = items;
    const home = match.home_team_id;
    m.line.simLog().length = 0;
    await expect(v.day.submitResult(match.id, home, match.revision)).rejects.toThrow("1 局沒有登記");
    // 勝敗填滿只是暫存，不會自動上傳或通知
    const filled = await v.day.recordGame(match.id, home, single.id, C2.id);
    expect(filled).toMatchObject({ uploaded: false, voided: [] });
    expect(await v.mn.notifyChange(filled)).toEqual([]);
    await expect(v.day.submitResult(match.id, home, match.revision)).rejects.toThrow("重新核對");
    expect(await reload()).toMatchObject({ status: "ready", submitted_at: null });
    await expect(v.day.submitResult(match.id, match.away_team_id, match.revision)).rejects.toThrow("對方隊長登記");
    let uploaded = await v.day.submitResult(match.id, home, match.revision);
    expect(uploaded.uploaded).toBe(true);
    await reload();
    await expect(v.day.submitResult(match.id, home, match.revision)).rejects.toThrow("等待雙方確認");
    // 送出後更正勝敗：退回比賽中、清掉確認，要重新送出
    await v.day.confirmMatch(match.id, C1.id, match.revision);
    expect(await v.day.recordGame(match.id, home, single.id, C1.id)).toMatchObject({ uploaded: false, voided: [] });
    expect(await reload()).toMatchObject({ status: "ready", submitted_at: null });
    expect((await v.mt.getMatchDetail(match, "all")).confirmed_teams).toEqual([]);
    await v.day.recordGame(match.id, home, single.id, C2.id);
    uploaded = await v.day.submitResult(match.id, home, (await reload()).revision);
    await v.mn.notifyChange(uploaded);
    for (const user of [CAP1, VICE1, CAP2]) expect(json(pushesTo(user))).toContain("TON80 OFF");
    await reload();
    expect(match).toMatchObject({ status: "review", home_wins: 1, away_wins: 1 });

    const stale = match.revision;
    expect((await v.day.confirmMatch(match.id, C1.id, stale)).confirmed).toBe(false);
    // 對方更正 Award → 已確認的一方要重新確認，並收到通知
    const changed = await v.day.addAward(match.id, C2.id, { itemId: single.id, playerId: ids.m2, code: "HAT", mark: "", times: "1" });
    expect(changed).toMatchObject({ uploaded: false, voided: [C1.id] });
    m.line.simLog().length = 0;
    await v.mn.notifyChange(changed);
    expect(json(pushesTo(CAP1))).toContain("重新確認");
    expect(pushesTo(CAP2)).toHaveLength(0);
    await expect(v.day.confirmMatch(match.id, C2.id, stale)).rejects.toThrow("有變更");

    await reload();
    expect((await v.day.confirmMatch(match.id, C1.id, match.revision)).confirmed).toBe(false);
    expect((await v.day.confirmMatch(match.id, C2.id, match.revision)).confirmed).toBe(true);
    expect((await reload()).status).toBe("confirmed");
    expect((await v.mt.listTeamHistory(C1.id)).map((x) => x.id)).toEqual([match.id]);

    await expect(v.day.recordGame(match.id, home, single.id, C1.id)).rejects.toThrow("洽系統管理員");
    await expect(m.db.sql`DELETE FROM match_awards WHERE match_id = ${match.id}`).rejects.toThrow();
    await expect(m.db.sql`UPDATE league_matches SET status = 'review' WHERE id = ${match.id}`).rejects.toThrow();
    // 還有一場，聯賽繼續
    expect((await v.lg.getLeague(leagueId))?.status).toBe("active");
    // 隊員離隊後歷史仍保留姓名
    await m.db.sql`DELETE FROM players WHERE id = ${ids.m2}`;
    expect(json(await v.mt.getMatchDetail(match, "all"))).toContain("乙隊員");
  });

  it("客隊可接手登記；全部賽事確認後聯賽自動完賽", async () => {
    const entries = await import("./entries");
    [, match] = await v.mt.listLeagueMatches(leagueId);
    for (const [team, player] of [[C1, ids.cap1], [C2, ids.cap2]] as const) {
      const event = await m.notify.openMatchEvent(team.id, match.id);
      await entries.recordEntry(team.id, event, player, "yes", "admin");
      await v.lg.saveLineup(team.id, event, new Map([[`${items[0].id}:1`, player]]));
      await v.day.submitLineup(team.id, event);
    }
    await v.day.takeScorer(match.id, match.away_team_id);
    for (const item of items) await v.day.recordGame(match.id, match.away_team_id, item.id, match.away_team_id);
    await v.day.submitResult(match.id, match.away_team_id, (await reload()).revision);
    await reload();
    await v.day.confirmMatch(match.id, C1.id, match.revision);
    await v.day.confirmMatch(match.id, C2.id, match.revision);
    expect((await v.lg.getLeague(leagueId))?.status).toBe("finished");
  });

  it("一局可以比 2 場加 1:1 時的加賽（三戰兩勝）；雪分只適用 01 多人賽；讓分與勝敗都分場計算", async () => {
    const entries = await import("./entries");
    const game = async (name: string, xuefen = false) => ({ gameTypeId: await gt(name), xuefen });
    await addPlayer("m3", C2, "乙新人", null); // 乙隊員在前面的測試已刪除
    await m.db.sql`UPDATE players SET level = CASE id WHEN ${ids.cap1} THEN '16.64' WHEN ${ids.m1} THEN '12.2' WHEN ${ids.cap2} THEN '14.8' ELSE '10.1' END
      WHERE id IN (${ids.cap1}, ${ids.m1}, ${ids.cap2}, ${ids.m3})`;
    const lg2 = await v.lg.createLeague({ name: "三戰兩勝盃", weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: "23:59", note: "" });

    // 設定規則
    const form = new FormData();
    form.set("slots", "2");
    form.set("game_type_id_1", await gt("701"));
    form.set("game_type_id_2", await gt("Cricket"));
    expect(v.lg.parseItem(form)).toEqual({ error: "有第 2 場時，請設定 1:1 時的加賽項目" });
    form.set("game_type_id_3", await gt("Cricket"));
    form.set("xuefen_1", "on");
    expect(v.lg.parseItem(form)).toEqual({ slots: 2, games: [await game("701", true), await game("Cricket"), await game("Cricket")] });
    await expect(v.lg.addItem(lg2, { slots: 2, games: [await game("701"), await game("Cricket")] })).rejects.toThrow("加賽");
    await expect(v.lg.addItem(lg2, { slots: 2, games: [await game("Cricket", true)] })).rejects.toThrow("雪分只適用 01 遊戲");
    await expect(v.lg.addItem(lg2, { slots: 1, games: [await game("701", true)] })).rejects.toThrow("雪分限多人賽");
    expect(await v.lg.addItem(lg2, v.lg.parseItem(form) as import("./leagues").ItemInput)).toBe("701（雪分）＋Cricket");
    const [item] = await v.lg.listItems(lg2);
    expect(item.games.map((g) => [g.game_no, g.name, g.xuefen])).toEqual([[1, "701", true], [2, "Cricket", false], [3, "Cricket", false]]);

    // 比賽項目整份儲存：修改、新增、調整順序、刪除一次完成；任何一局不合規定就全部不存
    const lg3 = await v.lg.createLeague({ name: "整份儲存盃", weekdays: [1], startTime: "20:00", note: "" });
    expect(await v.lg.saveItems(lg3, { updates: [], adds: [{ slots: 1, games: [await game("501")] }, { slots: 2, games: [await game("Cricket")] }] })).toEqual({ added: 2 });
    let its = await v.lg.listItems(lg3);
    expect(its.map((it) => [it.name, it.slots])).toEqual([["501", 1], ["Cricket", 2]]);
    const keep = (it: (typeof its)[number]) => ({ id: it.id, item: { slots: it.slots, games: it.games.map((g) => ({ gameTypeId: g.game_type_id, xuefen: g.xuefen })) } });
    await expect(v.lg.saveItems(lg3, { updates: [{ id: its[0].id, item: { slots: 1, games: [await game("701", true)] } }, keep(its[1])], adds: [] })).rejects.toThrow("第 1 局：雪分限多人賽");
    await expect(v.lg.saveItems(lg3, { updates: [keep(its[0])], adds: [] })).rejects.toThrow("重新整理");
    expect((await v.lg.listItems(lg3)).map((it) => it.name)).toEqual(["501", "Cricket"]);
    await v.lg.saveItems(lg3, {
      updates: [{ id: its[0].id, item: { slots: 2, games: [await game("701", true)] } }, keep(its[1])],
      adds: [{ slots: 1, games: [await game("1101")] }],
      move: { id: its[1].id, direction: -1 },
    });
    its = await v.lg.listItems(lg3);
    expect(its.map((it) => it.name)).toEqual(["Cricket", "701（雪分）", "1101"]);
    await v.lg.saveItems(lg3, { updates: its.slice(1).map(keep), adds: [], remove: its[0].id });
    expect((await v.lg.listItems(lg3)).map((it) => [it.name, it.position])).toEqual([["701（雪分）", 1], ["1101", 2]]);
    await v.lg.deleteLeague(lg3);

    // 開賽、雙方排賽（讓分用預設設定）
    for (const [team, players] of [[C1, [ids.cap1, ids.m1]], [C2, [ids.cap2, ids.m3]]] as const) {
      const race = (await v.lg.joinLeague(team.id, lg2))!;
      for (const p of players) await m.db.sql`INSERT INTO race_players (race_id, player_id) VALUES (${race}, ${p})`;
    }
    await m.db.sql`UPDATE leagues SET hc_enabled = TRUE WHERE id = ${lg2}`;
    await v.life.startLeague(lg2, { format: "single", startDate: taipeiToday(), skipDates: [] });
    const [mt] = await v.mt.listLeagueMatches(lg2);
    for (const [team, players] of [[C1, [ids.cap1, ids.m1]], [C2, [ids.cap2, ids.m3]]] as const) {
      const event = await m.notify.openMatchEvent(team.id, mt.id);
      for (const p of players) await entries.recordEntry(team.id, event, p, "yes", "admin");
      await v.lg.saveLineup(team.id, event, new Map([[`${item.id}:1`, players[0]], [`${item.id}:2`, players[1]]]));
      await v.day.submitLineup(team.id, event);
    }
    const detail = async () => (await v.mt.getMatchDetail((await v.mt.getMatch(mt.id))!, "all")).games[0];
    let g = await detail();
    expect(g.legs.map((l) => [l.label, l.name, l.state])).toEqual([["第 1 場", "701（雪分）", "open"], ["第 2 場", "Cricket", "open"], ["加賽", "Cricket", "waiting"]]);
    expect(g.players.map((p) => p.handicap)).toEqual([null, null, null, null]); // 多場時讓分看各場
    // 701 依 PPD：標準 29.32、23.35、27.29、20.75 → 讓 0、1014、345、1456 分，701 最低讓到 451
    expect(v.mt.legPlayers(g, g.legs[0], C1.id)).toBe("甲隊長 - 701、甲隊員 - 451");
    expect(v.mt.legPlayers(g, g.legs[0], C2.id)).toBe("乙隊長 - 451、乙新人 - 451");
    // Cricket 依 MPR
    expect(v.mt.legPlayers(g, g.legs[1], C2.id)).toBe("乙隊長 - 5 Mark、乙新人 - 8 Mark + 240 分");
    // 局的上方一次寫完：各場不同時依場次名稱分開，加賽與第 2 場同為 Cricket 只寫一次
    expect(v.mt.sideSummary(g, C2.id)).toBe("乙隊長 - 701（雪分）：451／Cricket：5 Mark、乙新人 - 701（雪分）：451／Cricket：8 Mark + 240 分");

    // 勝敗分場登記：1:1 才能加賽
    const [home, away] = [mt.home_team_id, mt.away_team_id];
    const record = (winner: string, gameNo: number) => v.day.recordGame(mt.id, home, item.id, winner, gameNo);
    await expect(record(home, 3)).rejects.toThrow("1:1");
    await record(home, 1);
    await record(away, 2);
    expect(await v.mt.getMatch(mt.id)).toMatchObject({ home_wins: 0, away_wins: 0 });
    await expect(v.day.submitResult(mt.id, home, (await v.mt.getMatch(mt.id))!.revision)).rejects.toThrow("沒有登記完");
    await record(away, 3);
    expect(await v.mt.getMatch(mt.id)).toMatchObject({ home_wins: 0, away_wins: 1 });
    g = await detail();
    expect([g.winner_team_id, v.mt.legScore(mt, g)]).toEqual([away, "1：2"]);

    // 第 2 場改成主隊贏：2:0，不需要的加賽自動清掉
    await record(home, 2);
    expect(await m.db.sql`SELECT game_no FROM match_games WHERE match_id = ${mt.id} ORDER BY game_no`).toEqual([{ game_no: 1 }, { game_no: 2 }]);
    g = await detail();
    expect([g.winner_team_id, v.mt.legScore(mt, g), g.legs[2].state]).toEqual([home, "2：0", "skipped"]);

    // 當日賽事整份儲存：勝敗與 Award 一次寫入，任何一筆不合規定就全部不存
    const homeCap = home === C1.id ? ids.cap1 : ids.cap2;
    const rev = (await v.mt.getMatch(mt.id))!.revision;
    const save = (team: string, entries: Partial<import("./match-day").MatchEntries>) =>
      v.day.saveMatchEntries(mt.id, team, { winners: [], addAwards: [], removeAwards: [], ...entries });
    await expect(save(home, {
      winners: [{ itemId: item.id, games: [away, away, null] }],
      addAwards: [{ itemId: item.id, playerId: homeCap, code: "MARK", mark: "4", times: "1" }],
    })).rejects.toThrow("MARK");
    expect((await v.mt.getMatch(mt.id))!.revision).toBe(rev);
    expect((await detail()).winner_team_id).toBe(home);
    await expect(save(away, { winners: [{ itemId: item.id, games: [away, away, null] }] })).rejects.toThrow("對方隊長");
    // 前兩場同一隊贏時，加賽直接略過
    expect((await save(home, {
      winners: [{ itemId: item.id, games: [away, away, home] }],
      addAwards: [{ itemId: item.id, playerId: homeCap, code: "HAT", mark: "", times: "2" }],
    })).changed).toBe(true);
    g = await detail();
    expect([g.winner_team_id, v.mt.legScore(mt, g), g.awards.map((x) => [x.award_code, x.times])]).toEqual([away, "0：2", [["HAT", 2]]]);
    await save(home, { winners: [{ itemId: item.id, games: [home, home, null] }], removeAwards: [g.awards[0].id] });
    g = await detail();
    expect([g.winner_team_id, g.awards.length]).toEqual([home, 0]);
    expect((await save(home, {})).changed).toBe(false);

    await v.day.submitResult(mt.id, home, (await v.mt.getMatch(mt.id))!.revision);
    expect(await v.mt.getMatch(mt.id)).toMatchObject({ status: "review", home_wins: 1, away_wins: 0 });
  });
});

describe("系統管理員管理隊伍：修改、變更密碼、刪除（停用）與恢復", () => {
  const D1 = "Udis1" + "0".repeat(28);
  const D2 = "Udis2" + "0".repeat(28);
  let team: Team;
  let admin: typeof import("./team-admin");
  let acc: typeof import("./accounts");

  beforeAll(async () => {
    admin = await import("./team-admin");
    acc = await import("./accounts");
    const created = await m.teams.createTeam("停用測試隊", "distest", "password-d");
    if ("error" in created) throw new Error(created.error);
    team = created.team;
  });

  it("修改隊名、帳號、主店；帳號不可重複；變更密碼後舊密碼失效", async () => {
    const info = { name: "新隊名", login: "New_Login", venueName: "新店", venueAddress: "新地址" };
    expect(await admin.updateTeamInfo(team.id, { ...info, login: "team2" })).toContain("已被其他隊伍使用");
    expect(await admin.updateTeamInfo(team.id, { ...info, login: "a" })).toContain("帳號需為");
    expect(await admin.updateTeamInfo(team.id, { ...info, name: "" })).toContain("隊伍名稱");
    expect(await m.teams.getTeam(team.id)).toMatchObject({ name: "停用測試隊", login: "distest" });
    expect(await admin.updateTeamInfo(team.id, info)).toBeNull();
    expect(await m.teams.getTeam(team.id)).toMatchObject({ name: "新隊名", login: "new_login", disabled_at: null });
    await m.teams.changePassword(team.id, "password-x");
    expect(await m.teams.verifyLogin("new_login", "password-d")).toBeNull();
    expect(await m.teams.verifyLogin("NEW_LOGIN", "password-x")).toMatchObject({ id: team.id });
  });

  it("停用後不能登入、不通知、不排入賽程；恢復後照舊；隊員可改申請別隊", async () => {
    const auth = await import("./auth");
    const officers = await import("./officers");
    const lg = await import("./leagues");
    const life = await import("./league-lifecycle");
    const headers = await import("next/headers");
    let cookie: string | undefined;
    vi.mocked(headers.cookies).mockResolvedValue({
      get: () => (cookie ? { value: cookie } : undefined),
      set: (_name: string, value: string) => void (cookie = value),
    } as never);

    team = (await m.teams.getTeam(team.id))!;
    await enroll(D1, "停用隊員", "", team);
    const { account } = await acc.registerAccount(D2, "申請中的人", "", "");
    await acc.applyToTeam(account.id, team.id);
    expect(await officers.saveOfficers(team.id, { captainId: (await find(D1, team))!.id, viceId: "", ownerLineUserId: "" })).toBeNull();
    const leagueId = await lg.createLeague({ name: "停用聯賽", weekdays: [1], startTime: "20:00", note: "" });
    await lg.addItem(leagueId, await oneGame("Fun Game", 1));
    for (const t of [T1, T2, team]) await lg.joinLeague(t.id, leagueId);
    await m.db.sql`UPDATE races SET signup_deadline = '19:50' WHERE league_id = ${leagueId} AND team_id = ${team.id}`;
    expect(await auth.logIn("new_login", "password-x")).toBe("ok");
    expect(await auth.currentTeam()).toMatchObject({ id: team.id });

    m.line.simLog().length = 0;
    expect(await admin.disableTeam(team.id)).toEqual({ rejected: 1 });
    expect(await admin.disableTeam(team.id)).toBeNull();
    // 待確認的申請被婉拒並通知申請人
    expect(await acc.currentApplication(account.id)).toMatchObject({ status: "rejected" });
    expect(json(m.line.simLog().filter((e) => e.userId === D2))).toContain("婉拒");
    // 既有登入立即失效，也不能再登入
    expect(await auth.currentTeam()).toBeNull();
    expect(await auth.logIn("new_login", "password-x")).toBe("disabled");
    expect(await auth.logIn("new_login", "wrong-pass")).toBe("invalid");
    expect(await find(D1, team)).toBeNull();
    expect(await officers.pushToOfficers(team.id, [])).toEqual({ sent: [], failed: ["隊伍已停用"] });
    // 其他隊伍與玩家都看不到，也不能申請
    expect((await m.teams.listTeams()).some((t) => t.id === team.id)).toBe(false);
    expect((await acc.listTeamChoices()).some((t) => t.id === team.id)).toBe(false);
    expect(await acc.applyToTeam(account.id, team.id)).toEqual({ kind: "team_not_found" });
    // 停用的隊伍不會卡住聯賽改時間，開賽時也不排入
    expect(await lg.updateLeague(leagueId, { name: "停用聯賽", weekdays: [1], startTime: "19:00", note: "" })).toBeNull();
    expect((await life.listStartCandidates(leagueId)).find((c) => c.team_id === team.id)?.active).toBe(false);

    expect(await admin.enableTeam(team.id)).toBe(true);
    expect(await admin.enableTeam(team.id)).toBe(false);
    expect(await auth.logIn("new_login", "password-x")).toBe("ok");
    expect(await find(D1, team)).toMatchObject({ name: "停用隊員" });

    await admin.disableTeam(team.id);
    expect((await life.startLeague(leagueId, { format: "single", startDate: "2099-01-01", skipDates: [] })).teams).toBe(2);
    // 申請不存在的隊伍不會離開原隊；改申請別隊成功後才離開
    const member = (await acc.findAccount(D1))!;
    expect(await acc.applyToTeam(member.id, "999999")).toEqual({ kind: "team_not_found" });
    expect(await acc.currentApplication(member.id)).toMatchObject({ status: "approved", team_id: team.id, team_disabled: true });
    expect(await acc.applyToTeam(member.id, T2.id)).toMatchObject({ kind: "applied" });
    expect(await acc.currentApplication(member.id)).toMatchObject({ status: "pending", team_id: T2.id });
  });

  it("已開賽的隊伍停用：不再發通知，也不能開啟賽事排賽，並回報未完成場數", async () => {
    const [race] = await m.db.sql<{ match_id: string }[]>`
      SELECT m.id AS match_id FROM league_matches m JOIN league_rounds d ON d.id = m.round_id JOIN races r ON r.league_id = d.league_id
      WHERE r.team_id = ${T2.id} AND m.home_team_id = ${T2.id} AND d.match_date = ${taipeiToday()} LIMIT 1`;
    const before = await admin.countUnfinishedMatches(T2.id);
    expect(before).toBeGreaterThan(0);
    await admin.disableTeam(T2.id);
    await expect(m.notify.openMatchEvent(T2.id, race.match_id)).rejects.toThrow();
    expect(await m.notify.notifyToday(new Date(), T2.id)).toEqual([]);
    await admin.enableTeam(T2.id);
    await expect(m.notify.openMatchEvent(T2.id, race.match_id)).resolves.toBeTruthy();
  });
});

describe("隊員等級：背景查詢鳳凰 General Rating，pdarts 補，查不到通知隊長", () => {
  type P = { plyrId: number; realname: string; nationcode: string; genRtg: string; mlPpd: string; mlMpr: string };
  const phoenix: Record<string, P[]> = {
    王小明: [{ plyrId: 1, realname: "王小明", nationcode: "TW", genRtg: "16.64", mlPpd: "28.85", mlMpr: "3.27" }],
    陳冠宇: [
      { plyrId: 2, realname: "陳冠宇", nationcode: "TW", genRtg: "14.43", mlPpd: "26.77", mlMpr: "3.03" },
      { plyrId: 3, realname: "陳冠宇", nationcode: "TW", genRtg: "12.87", mlPpd: "26.08", mlMpr: "2.90" },
    ],
    // 部分比對會帶出別人，要排除
    李補位: [{ plyrId: 4, realname: "李補位二", nationcode: "TW", genRtg: "9.00", mlPpd: "20", mlMpr: "2" }],
  };
  const pdPlayers: Record<string, { member_no: string; real_name: string }[]> = { 李補位: [{ member_no: "PD-9", real_name: "李補位" }] };
  const calls: string[] = [];
  // pdarts 網站目前的金鑰（anon、屬於 REF 專案）；網站可以換掉它。
  const REF = "abcdefghij0123456789";
  const jwt = (payload: object) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
  const SITE_KEY = jwt({ role: "anon", ref: REF });
  let siteUp = true;

  function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input));
    const ok = (data: unknown) => Promise.resolve(new Response(JSON.stringify(data), { status: 200 }));
    const text = (body: string, status = 200) => Promise.resolve(new Response(body, { status }));
    calls.push(url.hostname + url.pathname);
    if (url.hostname === "www.pdarts.com.tw") {
      if (!siteUp) return text("down", 503);
      if (url.pathname === "/") return text(`<html><script type="module" crossorigin src="/assets/index-abc.js"></script></html>`);
      // 網頁程式裡有其他專案的金鑰（service_role）當干擾，只能取 anon
      return text(`const a="https://${REF}.supabase.co",b="${jwt({ role: "service_role", ref: REF })}",c="${SITE_KEY}";`);
    }
    if (url.hostname === "play.phoenixdarts.com") {
      const key = url.searchParams.get("searchKey") ?? "";
      if (key === "連線錯") return Promise.resolve(new Response("busy", { status: 503 }));
      const list = phoenix[key] ?? [];
      return ok([{ playerList: list, playerTotCnt: list.length }]);
    }
    if (url.hostname !== `${REF}.supabase.co` || (init?.headers as Record<string, string>)?.apikey !== SITE_KEY) {
      return text(`{"message":"Invalid API key"}`, 401);
    }
    const fn = url.pathname.split("/").pop();
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (fn === "search_players") return ok({ ok: true, players: pdPlayers[body.p_q] ?? [] });
    if (fn === "get_official_ranking") return ok([{ member_no: "PD-9", real_name: "李補位", rating: 12.3, ppd: 25, mpr: 2.5 }]);
    if (fn === "public_player_card") return ok({ ok: false });
    return Promise.resolve(new Response("not found", { status: 404 }));
  }

  it("查到寫入等級、同名或查無時通知隊長一次、連線失敗不寫入", async () => {
    const refresh = await import("./ratings/refresh");
    const created = await m.teams.createTeam("等級隊", "rating_team", "password-r");
    if ("error" in created) throw new Error(created.error);
    const team = created.team;
    const OWNER = "Utest0000000000000000000000000rate";
    await m.db.sql`UPDATE teams SET owner_line_user_id = ${OWNER} WHERE id = ${team.id}`;
    const rows = await m.db.sql<{ id: string; name: string }[]>`
      INSERT INTO players (team_id, name, level) VALUES
        (${team.id}, '王小明', ''), (${team.id}, '陳冠宇', ''), (${team.id}, '林手填', 'Rt.8'), (${team.id}, '李補位', ''), (${team.id}, '連線錯', '')
      RETURNING id, name`;
    const id = (name: string) => rows.find((r) => r.name === name)!.id;

    vi.stubGlobal("fetch", fakeFetch);
    // 環境變數裡是舊金鑰：第一次查 pdarts 會失敗，自動從網站重新取得後成功
    process.env.PDARTS_SUPABASE_URL = "https://oldoldoldoldoldoldol.supabase.co";
    process.env.PDARTS_SUPABASE_KEY = jwt({ role: "anon", ref: "oldoldoldoldoldoldol" });
    try {
      const before = m.line.simLog().length;
      const s = await refresh.refreshPlayerRatings(rows.map((r) => r.id));
      expect(s).toMatchObject({ checked: 5, found: 2, missing: 2, errors: 1, notified: ["陳冠宇"] });

      const players = await m.db.sql<{ name: string; level: string; level_source: string }[]>`
        SELECT name, level, level_source FROM players WHERE team_id = ${team.id} ORDER BY id`;
      expect(players).toEqual([
        { name: "王小明", level: "16.64", level_source: "phoenix" },
        { name: "陳冠宇", level: "", level_source: "manual" },
        { name: "林手填", level: "Rt.8", level_source: "manual" }, // 查不到時保留手動填的等級，也不通知
        { name: "李補位", level: "12.30", level_source: "pdarts" },
        { name: "連線錯", level: "", level_source: "manual" },
      ]);
      const ratings = await m.db.sql<{ player_id: string; status: string; external_id: string }[]>`
        SELECT player_id, status, external_id FROM player_ratings WHERE player_id = ANY(${rows.map((r) => r.id)}::bigint[]) ORDER BY player_id`;
      expect(ratings.map((r) => [r.player_id, r.status, r.external_id])).toEqual([
        [id("王小明"), "found", "1"],
        [id("陳冠宇"), "ambiguous", ""],
        [id("林手填"), "not_found", ""],
        [id("李補位"), "found", "PD-9"],
      ]);
      // 鳳凰已有唯一答案時不查 pdarts；舊金鑰失敗 1 次 + 新金鑰 3 位
      expect(calls.filter((c) => c.endsWith("search_players")).length).toBe(4);
      expect(calls.filter((c) => c === "www.pdarts.com.tw/").length).toBe(1);
      expect(JSON.parse((await m.db.getSetting("pdarts_supabase"))!)).toMatchObject({ url: `https://${REF}.supabase.co`, key: SITE_KEY });

      const sent = m.line.simLog().slice(before).filter((e) => e.userId === OWNER);
      expect(sent).toHaveLength(1);
      expect(json(sent[0].messages)).toContain("陳冠宇（鳳凰國際站同名 2 位）");
      expect(json(sent[0].messages)).not.toContain("林手填");

      // 再更新一次（例如完賽後）：同一位不重複通知
      const again = await refresh.refreshPlayerRatings([id("陳冠宇")]);
      expect(again.notified).toEqual([]);
      expect(m.line.simLog().slice(before).filter((e) => e.userId === OWNER)).toHaveLength(1);

      // 聯賽的參賽隊員：只取參加中的隊伍
      const [league] = await m.db.sql<{ id: string }[]>`
        INSERT INTO leagues (name, weekdays, start_time) VALUES ('等級聯賽', ${[1]}, '20:00') RETURNING id`;
      const [race] = await m.db.sql<{ id: string }[]>`INSERT INTO races (team_id, league_id) VALUES (${team.id}, ${league.id}) RETURNING id`;
      await m.db.sql`INSERT INTO race_players (race_id, player_id) VALUES (${race.id}, ${id("王小明")}), (${race.id}, ${id("李補位")})`;
      expect(await refresh.leaguePlayerIds(league.id)).toEqual([id("王小明"), id("李補位")]);

      // 之後的查詢直接用存起來的新金鑰，不再打開網站
      const opened = calls.filter((c) => c === "www.pdarts.com.tw/").length;
      expect(await refresh.lookupRating("李補位")).toMatchObject({ status: "found", source: "pdarts", rating: 12.3 });
      expect(calls.filter((c) => c === "www.pdarts.com.tw/").length).toBe(opened);

      // pdarts 換了金鑰、網站又連不上：當作沒有 pdarts，不算失敗，鳳凰查得到的人照常
      await m.db.setSetting("pdarts_supabase", JSON.stringify({ url: `https://${REF}.supabase.co`, key: "revoked" }));
      siteUp = false;
      expect(await refresh.lookupRating("李補位")).toEqual({ status: "not_found", note: "鳳凰國際站查無資料（pdarts 暫時無法使用，沒有查詢）" });
      expect(await refresh.lookupRating("王小明")).toMatchObject({ status: "found", source: "phoenix" });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.PDARTS_SUPABASE_URL;
      delete process.env.PDARTS_SUPABASE_KEY;
    }
  }, 30_000);
});
