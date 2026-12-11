import { notFound } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { closeEvent } from "@/lib/close";
import { formatDate, formatInstant } from "@/lib/dates";
import { findEventByRosterToken } from "@/lib/events";
import { getTeam } from "@/lib/teams";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const event = await findEventByRosterToken((await params).token);
  const team = event ? await getTeam(event.team_id) : null;
  return { title: team ? `參加名單・${team.name}` : "參加名單" };
}

/** 唯讀頁面：沒有任何可寫入的表單。登記中顯示即時名單，截止後只讀封存的快照。 */
export default async function RosterPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let event = await findEventByRosterToken(token);
  if (!event) notFound();

  if (!event.closed_at && event.deadline_at <= new Date()) {
    await closeEvent(event.id).catch((err) => console.error(`[roster] 場次 ${event!.id} 封存失敗：`, err));
    event = (await findEventByRosterToken(token))!;
  }
  const closed = Boolean(event.closed_at);
  const team = await getTeam(event.team_id);

  return (
    <main className="public">
      <div className="hero">
        <div className="inner">
          <div className="kicker">🎯 {team?.name ?? "飛鏢聯賽"}・參加名單</div>
          <h1>{event.race_name}</h1>
          <div className="event-meta">
            <span><Icon name="calendar" size={15} />{formatDate(event.event_date)}</span>
            <span><Icon name="target" size={15} />{event.start_time} 開賽</span>
            <span><Icon name="clock" size={15} />{closed ? "已" : ""}截止 {formatInstant(event.deadline_at)}</span>
          </div>
        </div>
      </div>

      <div className="sheet">
        <div className="public-card">
          <div className="row between" style={{ marginBottom: 4 }}>
            {closed ? <span className="badge no">已截止・名單已封存</span> : <span className="badge yes dot live">登記中・即時名單</span>}
            <span className="faint">唯讀頁面</span>
          </div>
          {event.note && <div className="muted" style={{ marginTop: 8 }}>📝 {event.note}</div>}
          <div className="tally">
            <div className="t-yes"><b>{event.yes.length}</b><span>參加</span></div>
            <div className="t-no"><b>{event.no.length}</b><span>不參加</span></div>
            <div className="t-wait"><b>{event.pending.length}</b><span>未回覆</span></div>
          </div>
        </div>

        <div className="public-card">
          <h2 style={{ marginBottom: 8 }}>✅ 參加（{event.yes.length} 人）</h2>
          {event.yes.length === 0 ? (
            <div className="muted">{closed ? "沒有成員登記參加。" : "還沒有人登記參加。"}</div>
          ) : (
            <ol className="roster-list">
              {event.yes.map((name, i) => (
                <li key={`${name}-${i}`}>
                  <span className="idx">{i + 1}</span>
                  <Avatar name={name} />
                  <span className="title">{name}</span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="public-card">
          <div className="group-label" style={{ marginTop: 0 }}>不參加（{event.no.length}）</div>
          <div className="namelist">
            {event.no.length ? event.no.map((n, i) => <span className="n" key={`${n}-${i}`}>{n}</span>) : <span className="faint">—</span>}
          </div>
          <div className="group-label">未回覆（{event.pending.length}）</div>
          <div className="namelist">
            {event.pending.length ? event.pending.map((n, i) => <span className="n" key={`${n}-${i}`}>{n}</span>) : <span className="faint">—</span>}
          </div>
        </div>

        <p className="footnote">
          {closed ? "名單於截止時封存，之後不會再變動。" : "要更改回覆，請在 LINE Bot 的比賽通知中按「參加／不參加」。重新整理可看到最新名單。"}
        </p>
      </div>
    </main>
  );
}
