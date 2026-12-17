import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { formatDate, formatInstant, taipeiNow } from "@/lib/dates";
import type { EventPlayer } from "@/lib/entries";
import type { EventView } from "@/lib/events";
import { versus, venueText } from "@/lib/matches";
import { rosterUrl } from "@/lib/urls";
import { adminRespond, remindEvent } from "./actions";
import { ConfirmButton } from "./ui";

const SOURCE: Record<string, string> = { line: "LINE", api: "API", admin: "代填", web: "舊版網頁" };

function StatusBadge({ event }: { event: EventView }) {
  if (event.closed_at) return <span className="badge no">已截止封存</span>;
  if (event.notified_at) return <span className="badge yes dot live">登記中</span>;
  if (event.notify_error) return <span className="badge error">通知失敗</span>;
  return <span className="badge pending">尚未通知</span>;
}

function Tally({ event }: { event: EventView }) {
  const total = event.yes.length + event.no.length + event.pending.length || 1;
  return (
    <>
      <div className="tally">
        <div className="t-yes"><b>{event.yes.length}</b><span>參加</span></div>
        <div className="t-no"><b>{event.no.length}</b><span>不參加</span></div>
        <div className="t-wait"><b>{event.pending.length}</b><span>未回覆</span></div>
      </div>
      <div className="progress" aria-hidden="true">
        <i className="p-yes" style={{ width: `${(event.yes.length / total) * 100}%` }} />
        <i className="p-no" style={{ width: `${(event.no.length / total) * 100}%` }} />
      </div>
    </>
  );
}

function Names({ label, names, tone }: { label: string; names: string[]; tone?: "yes" }) {
  return (
    <>
      <div className="group-label">{label}（{names.length}）</div>
      {names.length === 0 ? (
        <div className="faint">—</div>
      ) : (
        <div className={`namelist${tone ? ` ${tone}` : ""}`}>
          {names.map((n, i) => <span className="n" key={`${n}-${i}`}>{n}</span>)}
        </div>
      )}
    </>
  );
}

function PlayerRows({ players, eventId, backPath }: { players: EventPlayer[]; eventId: string; backPath: string }) {
  if (players.length === 0) return <div className="faint" style={{ marginTop: 12 }}>這個聯賽還沒有成員。</div>;
  const action = adminRespond.bind(null, eventId);
  return (
    <ul className="list compact" style={{ margin: "14px -20px -18px", borderTop: "1px solid var(--border)" }}>
      {players.map((p) => (
        <li key={p.id} className="row between nowrap">
          <div className="person">
            <Avatar name={p.label} small />
            <div className="who">
              <div className="name">{p.label}</div>
              <div className="sub">
                {p.status
                  ? `${SOURCE[p.source ?? ""] ?? ""}${p.updated_at ? ` · ${formatInstant(p.updated_at)}` : ""}`
                  : p.has_line ? "等待回覆" : "未綁定 LINE，收不到通知"}
              </div>
            </div>
          </div>
          <form action={action} className="choice">
            <input type="hidden" name="player_id" value={p.id} />
            <input type="hidden" name="back" value={backPath} />
            <button type="submit" name="status" value="yes" className={p.status === "yes" ? "on-yes" : undefined} aria-pressed={p.status === "yes"}>參加</button>
            <button type="submit" name="status" value="no" className={p.status === "no" ? "on-no" : undefined} aria-pressed={p.status === "no"}>不參加</button>
          </form>
        </li>
      ))}
    </ul>
  );
}

/** 單一場次。給 players 時顯示可代填的成員清單，否則顯示名單。 */
export function EventCard({
  event,
  showRace,
  players,
  backPath = "/admin",
}: {
  event: EventView;
  showRace?: boolean;
  players?: EventPlayer[];
  backPath?: string;
}) {
  const open = !event.closed_at;
  const url = rosterUrl(event.roster_token);
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>{showRace ? event.race_name : formatDate(event.event_date)}</h2>
          <div className="event-meta" style={{ marginTop: 6 }}>
            {showRace && <span><Icon name="calendar" size={15} />{formatDate(event.event_date)}</span>}
            <span><Icon name="target" size={15} />開賽 {event.start_time}</span>
            <span><Icon name="clock" size={15} />截止 {formatInstant(event.deadline_at)}</span>
          </div>
        </div>
        <StatusBadge event={event} />
      </div>
      <div className="card-body">
        {event.opponent && <div style={{ marginBottom: 6 }}><b>{versus(event)}</b><div className="muted venue-line"><Icon name="pin" size={15} /> {venueText(event)}</div></div>}
        {event.note && <div className="muted" style={{ marginBottom: 6 }}>📝 {event.note}</div>}
        <div className="faint">
          {event.notified_at
            ? `LINE 通知：${formatInstant(event.notified_at)} 發送${event.recipients != null ? `給 ${event.recipients} 位成員` : ""}`
            : "尚未發送 LINE 通知"}
        </div>
        {event.notify_error && <div className="alert error" style={{ margin: "10px 0 0" }}>通知失敗：{event.notify_error}</div>}
        <Tally event={event} />
        {open && players ? (
          <PlayerRows players={players} eventId={event.id} backPath={backPath} />
        ) : (
          <>
            <Names label="參加" names={event.yes} tone="yes" />
            <Names label="不參加" names={event.no} />
            <Names label="未回覆" names={event.pending} />
          </>
        )}
      </div>
      <div className="card-foot">
        <a className="button sm" href={url} target="_blank" rel="noreferrer">
          <Icon name="link" size={15} /> {open ? "唯讀參加名單" : "最終名單"}
        </a>
        {event.race_id && (event.match_id || event.event_date >= taipeiNow().date) && (
          <a className="button sm" href={`/admin/events/${event.id}/lineup`}>
            <Icon name="users" size={15} /> 排定出賽
          </a>
        )}
        {open && event.pending.length > 0 && (
          <form action={remindEvent.bind(null, event.id)}>
            <input type="hidden" name="back" value={backPath} />
            <ConfirmButton className="sm" message={`確定要透過 LINE 提醒 ${event.pending.length} 位尚未回覆的成員嗎？（會使用訊息額度）`}>
              <Icon name="bell" size={15} /> 提醒未回覆（{event.pending.length}）
            </ConfirmButton>
          </form>
        )}
      </div>
    </section>
  );
}
