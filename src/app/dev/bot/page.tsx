import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icons";
import { formatDate, formatInstant } from "@/lib/dates";
import { requireAdmin } from "@/lib/auth";
import { sql } from "@/lib/db";
import { isDryRun, simLog } from "@/lib/line";
import { MENUS } from "@/lib/richmenu";

const MENU_EMOJI: Record<string, string> = { target: "🎯", list: "📋", users: "👥", user: "👤", edit: "✏️", flag: "🚩", help: "❓", inbox: "📥", home: "🏠" };
import { FlexView } from "./flex";
import { ScrollToBottom } from "./scroll";
import { simClear, simDaily, simExpire, simFollow, simPostback, simText, type SimChannel } from "./actions";

const CHANNELS: { id: SimChannel; label: string }[] = [
  { id: "team", label: "隊伍官方帳號" },
  { id: "register", label: "系統官方帳號（註冊／管理員）" },
];

export const dynamic = "force-dynamic";
export const metadata = { title: "LINE 模擬器" };

const USERS = [
  { id: "Udev000000000000000000000000000001", label: "測試帳號 A" },
  { id: "Udev000000000000000000000000000002", label: "測試帳號 B" },
  { id: "Udev000000000000000000000000000003", label: "測試帳號 C" },
  { id: "Udev000000000000000000000000000004", label: "新朋友 D" },
];

export default async function SimulatorPage({ searchParams }: { searchParams: Promise<{ u?: string; ch?: string }> }) {
  if (!isDryRun()) notFound();
  const team = await requireAdmin();
  const { u, ch: rawCh } = await searchParams;
  const userId = USERS.some((x) => x.id === u) ? u! : USERS[0].id;
  const ch: SimChannel = CHANNELS.find((c) => c.id === rawCh)?.id ?? "team";
  const logKey = ch === "team" ? team.id : ch;

  const [players, events] = await Promise.all([
    sql<{ line_user_id: string; name: string; nickname: string }[]>`
      SELECT line_user_id, name, nickname FROM players WHERE team_id = ${team.id} AND line_user_id LIKE 'Udev%'`,
    sql<{ id: string; race: string; event_date: string; deadline_at: Date }[]>`
      SELECT e.id, r.name AS race, e.event_date::text AS event_date, e.deadline_at
      FROM race_events e JOIN races r ON r.id = e.race_id
      WHERE e.team_id = ${team.id} AND e.closed_at IS NULL ORDER BY e.deadline_at`,
  ]);
  const registered = new Map(players.map((p) => [p.line_user_id, p]));
  const log = simLog().filter((e) => e.teamId === logKey && e.userId === userId);
  const lastBot = [...log].reverse().find((e) => e.from === "bot");
  const quick = (lastBot?.messages.at(-1) as { quickReply?: { items: { action: { label: string; text: string } }[] } } | undefined)?.quickReply?.items ?? [];
  const postback = (data: string, displayText?: string) => simPostback.bind(null, ch, userId, data, displayText);
  const me = USERS.find((x) => x.id === userId)!;

  return (
    <main className="main">
      <div className="container">
        <header className="page-head">
          <div>
            <div className="crumb"><Link href="/admin">← 回主控台</Link></div>
            <h1>LINE Bot 模擬器</h1>
            <p>本機測試用。訊息不會送到 LINE；推播（比賽通知、審核結果）也會出現在對應帳號的聊天中。</p>
          </div>
        </header>

        <div className="sim">
          <div>
            <section className="card">
              <div className="card-head"><h2>官方帳號</h2></div>
              <ul className="list compact">
                {CHANNELS.map((c) => (
                  <li key={c.id}>
                    <Link href={`/dev/bot?u=${userId}&ch=${c.id}`} style={{ fontWeight: c.id === ch ? 800 : 500, color: c.id === ch ? "var(--brand)" : "var(--ink)" }}>
                      {c.label}{c.id === "team" ? `（${team.name}）` : ""}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>

            <section className="card">
              <div className="card-head"><h2>切換測試帳號</h2></div>
              <ul className="list compact">
                {USERS.map((x) => {
                  const p = registered.get(x.id);
                  return (
                    <li key={x.id}>
                      <Link href={`/dev/bot?u=${x.id}&ch=${ch}`} style={{ fontWeight: x.id === userId ? 800 : 500, color: x.id === userId ? "var(--brand)" : "var(--ink)" }}>
                        {x.label}
                      </Link>
                      <div className="faint">{p ? `已綁定：${p.name}${p.nickname ? `（${p.nickname}）` : ""}` : "未綁定"}</div>
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="card">
              <div className="card-head"><h2>帳號事件</h2></div>
              <div className="card-body stack">
                <form action={simFollow.bind(null, ch, userId, true)}><button type="submit" className="line" style={{ width: "100%" }}>加入好友</button></form>
                <form action={simFollow.bind(null, ch, userId, false)}><button type="submit" className="sm" style={{ width: "100%" }}>封鎖 Bot</button></form>
                <form action={simClear.bind(null, ch, userId)}><button type="submit" className="sm ghost" style={{ width: "100%" }}>清除聊天紀錄</button></form>
              </div>
            </section>

            <section className="card">
              <div className="card-head"><h2>測試工具</h2></div>
              <div className="card-body stack">
                <form action={simDaily.bind(null, userId)}>
                  <button type="submit" className="sm" style={{ width: "100%" }}><Icon name="bell" size={15} /> 執行今日通知</button>
                </form>
                <div className="faint" style={{ marginTop: 8 }}>登記中的場次（測試「已過期」）：</div>
                {events.length === 0 && <div className="faint">— 無 —</div>}
                {events.map((e) => (
                  <form key={e.id} action={simExpire.bind(null, userId, e.id)} className="row between nowrap">
                    <span className="muted" style={{ fontSize: "0.8rem" }}>{e.race} {formatDate(e.event_date).slice(5)}<br />截止 {formatInstant(e.deadline_at)}</span>
                    <button type="submit" className="sm danger">立即截止</button>
                  </form>
                ))}
              </div>
            </section>
          </div>

          <div className="phone">
            <div className="phone-screen">
              <div className="phone-bar"><Icon name="target" /> {ch === "team" ? team.name : CHANNELS.find((c) => c.id === ch)!.label}・{me.label}</div>
              <div className="chat" id="chat">
                {log.length === 0 && <div className="bubble-text" style={{ alignSelf: "center", opacity: 0.8 }}>按左側「加入好友」開始，或輸入任何文字。</div>}
                {log.map((entry) => (
                  <div key={entry.id} className={`msg ${entry.from}`}>
                    {entry.from === "bot" && entry.kind !== "reply" && <span className="push-tag">{entry.kind === "multicast" ? "推播・比賽通知" : "推播"}</span>}
                    {entry.messages.map((m, i) =>
                      m.type === "flex" ? (
                        <FlexView key={i} contents={m.contents as Record<string, unknown>} postback={postback} />
                      ) : (
                        <div key={i} className="bubble-text">{String(m.text ?? "")}</div>
                      ),
                    )}
                    <span className="meta">{formatInstant(entry.at)}</span>
                  </div>
                ))}
              </div>
              {quick.length > 0 && (
                <div className="quick">
                  {quick.map((q, i) => (
                    <form key={i} action={postback(q.action.text, q.action.text)}>
                      <button type="submit">{q.action.label}</button>
                    </form>
                  ))}
                </div>
              )}
              <form action={simText.bind(null, ch, userId)} className="composer">
                <input type="text" name="text" placeholder="輸入訊息…" autoComplete="off" autoFocus />
                <button type="submit" className="line"><Icon name="send" size={16} /></button>
              </form>
              <div className="richmenu">
                {(ch === "team" ? MENUS.team : MENUS.player).map((item) => (
                  <form key={item.text} action={postback(item.text, item.text)}>
                    <button type="submit"><span>{MENU_EMOJI[item.icon]}</span>{item.label}</button>
                  </form>
                ))}
              </div>
              <div className="richmenu-label">▲ 圖文選單（常駐{ch === "team" ? "・本隊官方帳號" : "・系統官方帳號"}）</div>
            </div>
          </div>
        </div>
      </div>
      <ScrollToBottom target="chat" count={log.length} />
    </main>
  );
}
