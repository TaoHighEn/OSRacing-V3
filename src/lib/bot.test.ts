// LINE Bot 完整流程的整合測試：用 PGlite 起一個真的 Postgres，LINE 走模擬模式。
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@vercel/queue", () => ({ send: vi.fn() }));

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
const B2 = "Utest00000000000000000000000000000c"; // 第二隊的隊員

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
  await m.db.sql.unsafe(await readFile(new URL("../../db/schema.sql", import.meta.url), "utf8"));
  // 今天（台灣）就是比賽日，截止在 23:59。
  const weekday = new Date(Date.now() + 8 * 3600_000).getUTCDay();
  [T1] = await m.teams.listTeams();
  const created = await m.teams.createTeam("第二隊", "Team2", "password-2");
  if ("error" in created) throw new Error(created.error);
  T2 = created.team;
  // 聯賽共用；races 為各隊參加。登記開始設 00:00，測試隨時可發通知。
  const [l1, l2] = await m.db.sql<{ id: string }[]>`
    INSERT INTO leagues (name, weekdays, start_time, created_by_team)
    VALUES ('測試聯賽', ${[weekday]}, '23:59', ${T1.id}), ('第二隊聯賽', ${[weekday]}, '23:59', ${T2.id})
    RETURNING id`;
  await m.db.sql`
    INSERT INTO races (team_id, league_id, notify_time, signup_deadline)
    VALUES (${T1.id}, ${l1.id}, '00:00', '23:58'), (${T2.id}, ${l2.id}, '00:00', '23:58')`;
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
  it("系統管理員建立的聯賽不屬於任何隊伍，各隊可自行參加", async () => {
    const lg = await import("./leagues");
    const leagueId = await lg.createSystemLeague({ name: "官方盃", weekdays: [1, 3], startTime: "20:00", note: "" });
    const league = await lg.getLeague(leagueId);
    expect(league?.created_by_team).toBeNull();
    expect(league?.creator_name).toBe("系統管理員");
    expect(await lg.listLeagueTeams(leagueId)).toEqual([]);
    expect(lg.canDelete(league!, T1.id)).toBe(false);
    const raceId = await lg.joinLeague(T1.id, leagueId);
    const [race] = await m.db.sql<{ name: string; start_time: string }[]>`SELECT name, start_time FROM races WHERE id = ${raceId}`;
    expect(race).toEqual({ name: "官方盃", start_time: "20:00" });
    await lg.deleteLeague(leagueId);
  });

  it("聯賽資訊共用、登記時間各隊自訂、排人並透過本隊 LINE 傳送", async () => {
    const lg = await import("./leagues");
    const entries = await import("./entries");
    const weekday = new Date(Date.now() + 8 * 3600_000).getUTCDay();

    // T1 建立聯賽（自動參加），T2 參加
    const { leagueId, raceId: r1 } = await lg.createLeague(T1.id, { name: "共用盃", weekdays: [weekday], startTime: "23:59", note: "" });
    const r2 = await lg.joinLeague(T2.id, leagueId);
    expect(await lg.joinLeague(T2.id, leagueId)).toBe(r2); // 重複參加不會多一列
    await lg.addItem(leagueId, { name: "501 單打", slots: 1 });
    await lg.addItem(leagueId, { name: "Cricket 雙打", slots: 2 });
    const items = await lg.listItems(leagueId);
    expect(items.map((i) => i.name)).toEqual(["501 單打", "Cricket 雙打"]);

    // 任何隊伍修改聯賽資訊 → 兩隊一起生效
    expect(await lg.updateLeague(leagueId, { name: "共用盃 2", weekdays: [weekday], startTime: "23:59", note: "台北" })).toBeNull();
    const synced = await m.db.sql<{ name: string; note: string }[]>`SELECT name, note FROM races WHERE league_id = ${leagueId}`;
    expect(synced).toEqual([{ name: "共用盃 2", note: "台北" }, { name: "共用盃 2", note: "台北" }]);

    // 登記時間各隊自訂：T1 00:00 開始、T2 23:59 開始（還沒到）
    await m.db.sql`UPDATE races SET notify_time = '00:00', signup_deadline = '23:58' WHERE id = ${r1}`;
    await m.db.sql`UPDATE races SET notify_time = '23:59', signup_deadline = NULL WHERE id = ${r2}`;
    const a = (await find(A))!;
    const b = (await find(B))!;
    await m.db.sql`INSERT INTO race_players (race_id, player_id) VALUES (${r1}, ${a.id}), (${r1}, ${b.id})`;
    await m.db.sql`UPDATE players SET line_followed = true WHERE id IN (${a.id}, ${b.id})`;
    const t2player = await m.db.sql<{ id: string }[]>`
      INSERT INTO players (team_id, name, line_user_id, line_followed) VALUES (${T2.id}, '台中甲', 'Utest0000000000000000000000000000t2', true) RETURNING id`;
    await m.db.sql`INSERT INTO race_players (race_id, player_id) VALUES (${r2}, ${t2player[0].id})`;
    const t2 = (await m.notify.notifyToday(new Date(), T2.id)).find((r) => r.race === "共用盃 2");
    if (new Date(Date.now() + 8 * 3600_000).toISOString().slice(11, 16) < "23:59") expect(t2?.status).toBe("not_yet");
    const t1 = (await m.notify.notifyToday(new Date(), T1.id)).find((r) => r.race === "共用盃 2");
    expect(t1).toMatchObject({ status: "sent", recipients: 2 });

    // 出賽安排：只能排回覆「參加」的人
    const [event] = await m.db.sql<{ id: string }[]>`SELECT id FROM race_events WHERE race_id = ${r1}`;
    expect(await entries.recordEntry(T1.id, event.id, a.id, "yes", "admin")).toBe("ok");
    expect(await entries.recordEntry(T1.id, event.id, b.id, "no", "admin")).toBe("ok");
    expect((await lg.listCandidates(event.id, r1)).map((c) => c.id)).toEqual([a.id]);
    const [single, doubles] = items;
    await expect(lg.saveLineup(T1.id, event.id, new Map([[`${single.id}:1`, b.id]]))).rejects.toThrow("沒有回覆參加");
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
    expect(json(pushed[0].messages)).toContain("你的項目：501 單打、Cricket 雙打");

    // 項目人數減少 → 超出的安排移除；刪除權限只限建立的隊伍
    await lg.updateItem(leagueId, doubles.id, { name: "Cricket 雙打", slots: 1 });
    const league = (await lg.getLeague(leagueId))!;
    expect(lg.canDelete(league, T1.id)).toBe(true);
    expect(lg.canDelete(league, T2.id)).toBe(false);

    // 輪空日各隊自訂：T1 設今天輪空只取消 T1 的場次，T2 不受影響
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    await m.db.sql`UPDATE races SET notify_time = '00:00' WHERE id = ${r2}`;
    expect((await m.notify.notifyToday(new Date(), T2.id)).find((r) => r.race === "共用盃 2")?.status).toBe("sent");
    expect(await lg.addRaceByeDate(T1.id, r1, today)).toBe(true);
    const open = await m.db.sql<{ race_id: string }[]>`
      SELECT race_id FROM race_events WHERE race_id IN (${r1}, ${r2}) AND event_date = ${today} AND closed_at IS NULL`;
    expect(open.map((e) => e.race_id)).toEqual([r2]);
    expect(await m.db.sql`SELECT 1 FROM race_bye_dates WHERE race_id = ${r2}`).toHaveLength(0);

    // T2 退出：聯賽保留；T1 刪除：全部消失
    await lg.leaveLeague(T2.id, r2);
    expect(await lg.listLeagueTeams(leagueId)).toHaveLength(1);
    await lg.deleteLeague(leagueId);
    expect(await lg.getLeague(leagueId)).toBeNull();
    expect(await m.db.sql`SELECT 1 FROM races WHERE id = ${r1}`).toHaveLength(0);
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
