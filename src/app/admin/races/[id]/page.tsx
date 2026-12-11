import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { requireAdmin } from "@/lib/auth";
import { sweepOverdue } from "@/lib/close";
import { formatDate, formatInstant, formatWeekdays, nextOccurrence, taipeiNow, weekdayOf } from "@/lib/dates";
import { listByeDates, playerLabel, sql, type Race } from "@/lib/db";
import { listItems, listLineupEvents } from "@/lib/leagues";
import { listEventPlayers } from "@/lib/entries";
import { listRaceEvents } from "@/lib/events";
import { listPendingRequests } from "@/lib/memberships";
import { addByeDate, leaveLeagueAction, removeByeDate, sendNext, setRacePlayers, updateRaceSettings } from "../../actions";
import { EventCard } from "../../event-card";
import { RequestsList } from "../../requests-list";
import { Empty, FlashMessage, PageHead, SignupFields, type Flash } from "../../shared";
import { ConfirmButton } from "../../ui";

export const dynamic = "force-dynamic";

type PlayerRow = { id: string; name: string; nickname: string; line_user_id: string | null; line_followed: boolean; bound: boolean };

export default async function RacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Flash>;
}) {
  const team = await requireAdmin();
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const flash = await searchParams;

  const [race] = await sql<Race[]>`
    SELECT id, team_id, league_id, notify_time, name, weekdays, start_time, signup_deadline, note, active FROM races
    WHERE id = ${id} AND team_id = ${team.id}`;
  if (!race) notFound();

  await sweepOverdue();

  const today = taipeiNow().date;
  const [players, events, byeDates, requests, items, lineupEvents] = await Promise.all([
    sql<PlayerRow[]>`
      SELECT p.id, p.name, p.nickname, p.line_user_id, p.line_followed,
             EXISTS (SELECT 1 FROM race_players rp WHERE rp.race_id = ${id} AND rp.player_id = p.id) AS bound
      FROM players p WHERE p.team_id = ${team.id} ORDER BY p.name, p.id`,
    listRaceEvents(team.id, id),
    listByeDates(id),
    listPendingRequests(team.id).then((all) => all.filter((r) => r.race_id === id)),
    listItems(race.league_id),
    listLineupEvents(team.id, id, today),
  ]);
  const eventPlayers = await Promise.all(events.map((e) => (e.closed_at ? Promise.resolve(undefined) : listEventPlayers(e.id, e.race_id))));
  const nextDate = nextOccurrence(race.weekdays, race.start_time, race.signup_deadline, byeDates);
  const members = players.filter((p) => p.bound);
  const reachable = members.filter((p) => p.line_user_id && p.line_followed).length;
  const path = `/admin/races/${id}`;

  return (
    <>
      <PageHead
        crumb={<Link href="/admin/races">聯賽</Link>}
        title={<>{race.name} {!race.active && <span className="badge no">停用</span>}</>}
        subtitle={`${formatWeekdays(race.weekdays)} ${race.start_time} 開賽・本隊 ${race.notify_time} 開始登記、${race.signup_deadline ?? "開賽前 30 分鐘"}截止${race.note ? `・${race.note}` : ""}`}
        actions={<Link className="button" href={`/admin/leagues/${race.league_id}`}><Icon name="target" size={15} /> 聯賽資訊與項目</Link>}
      />
      <FlashMessage flash={flash} />

      <div className="grid grid-main">
        <div>
          <section className="card">
            <div className="card-head">
              <div>
                <h2>下一場：{formatDate(nextDate)}</h2>
                <p>系統會在比賽當天 {race.notify_time}（本隊的登記開始時間）自動透過本隊 LINE 通知成員。也可以現在立即通知。</p>
              </div>
            </div>
            <div className="card-foot">
              <form action={sendNext.bind(null, id)}>
                <ConfirmButton className="primary" message={`確定要把 ${formatDate(nextDate)} 的比賽通知發送給 ${reachable} 位成員嗎？（每位成員計一則訊息額度）`}>
                  <Icon name="send" size={16} /> 立即通知 {reachable} 位成員
                </ConfirmButton>
              </form>
              {reachable < members.length && (
                <span className="faint">另有 {members.length - reachable} 位成員未綁定 LINE 或已封鎖 Bot，收不到通知</span>
              )}
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>出賽安排</h2>
                <p>每個比賽日，從回覆「參加」的成員中為各比賽項目排定上場人員，再透過本隊 LINE 傳給上場的隊友。</p>
              </div>
            </div>
            {items.length === 0 ? (
              <div className="card-body muted">
                這個聯賽還沒有比賽項目，請先到 <Link href={`/admin/leagues/${race.league_id}`}>聯賽資訊</Link> 新增。
              </div>
            ) : lineupEvents.length === 0 ? (
              <div className="card-body muted">今天以後還沒有場次。場次會在比賽當天 {race.notify_time} 通知時產生，或按上方「立即通知」。</div>
            ) : (
              <ul className="list compact">
                {lineupEvents.map((e) => (
                  <li key={e.id} className="row between">
                    <span>
                      {formatDate(e.event_date)}{" "}
                      {e.lineup_sent_at
                        ? <span className="badge yes">已傳送 {formatInstant(e.lineup_sent_at)}</span>
                        : <span className="badge pending">尚未傳送</span>}
                    </span>
                    <Link className="button sm" href={`/admin/events/${e.id}/lineup`}>排定出賽</Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <h2 style={{ margin: "4px 0 12px" }}>近期場次</h2>
          {events.length === 0 ? (
            <section className="card"><Empty icon="📅">尚未產生場次</Empty></section>
          ) : (
            events.map((event, i) => <EventCard key={event.id} event={event} players={eventPlayers[i]} backPath={path} />)
          )}
        </div>

        <div>
          {requests.length > 0 && (
            <section className="card">
              <div className="card-head"><h2>待審核申請（{requests.length}）</h2></div>
              <RequestsList requests={requests} backPath={path} />
            </section>
          )}

          <section className="card">
            <div className="card-head">
              <div>
                <h2>成員（{members.length}）</h2>
                <p>勾選即加入，不需經過申請。</p>
              </div>
            </div>
            <div className="card-body">
              {players.length === 0 ? (
                <div className="muted">還沒有成員。請成員加入 LINE Bot 並註冊。</div>
              ) : (
                <form action={setRacePlayers.bind(null, id)}>
                  <div className="chips" style={{ marginBottom: 14 }}>
                    {players.map((p) => (
                      <label className="chip" key={p.id} title={p.line_user_id ? "已綁定 LINE" : "未綁定 LINE"}>
                        <input type="checkbox" name="player_ids" value={p.id} defaultChecked={p.bound} />
                        <Avatar name={playerLabel(p)} small />
                        {playerLabel(p)}
                        {!p.line_user_id && <span className="faint">・無 LINE</span>}
                      </label>
                    ))}
                  </div>
                  <button className="primary" type="submit">儲存成員</button>
                </form>
              )}
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>本隊登記設定</h2>
                <p>只影響本隊。修改會套用到尚未截止的場次。</p>
              </div>
            </div>
            <div className="card-body">
              <form action={updateRaceSettings.bind(null, id)}>
                <SignupFields race={race} />
                <label className="switch" style={{ marginBottom: 16 }}>
                  <input type="checkbox" name="active" defaultChecked={race.active} />
                  啟用（停用後本隊不會自動通知，也不會出現在本隊 LINE 聯賽列表）
                </label>
                <div><button className="primary" type="submit">儲存設定</button></div>
              </form>
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>本隊輪空日</h2>
                <p>只影響本隊：當天不比賽，也不發送通知。</p>
              </div>
            </div>
            {byeDates.length > 0 && (
              <ul className="list compact">
                {byeDates.map((date) => (
                  <li key={date} className="row between">
                    <span>
                      {formatDate(date)}{" "}
                      {date < today && <span className="badge no">已過</span>}{" "}
                      {!race.weekdays.includes(weekdayOf(date)) && <span className="badge pending">非比賽日</span>}
                    </span>
                    <form action={removeByeDate.bind(null, id, date)}>
                      <button type="submit" className="sm ghost">移除</button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            <div className="card-foot">
              <form action={addByeDate.bind(null, id)} className="row grow nowrap">
                <input type="date" name="bye_date" required min={today} className="grow" />
                <ConfirmButton message="新增輪空日後，本隊當天不會發送通知。如果當天的通知已發出，本隊該場次會被取消，已登記的回覆也會刪除。確定新增嗎？">
                  新增
                </ConfirmButton>
              </form>
            </div>
          </section>

          <section className="card danger-zone">
            <div className="card-head">
              <div>
                <h2>退出聯賽</h2>
                <p>刪除本隊在這個聯賽的成員、加入申請與尚未截止的場次；已封存的名單保留。聯賽本身保留給其他隊伍。</p>
              </div>
            </div>
            <div className="card-foot">
              <form action={leaveLeagueAction.bind(null, id)}>
                <ConfirmButton className="danger" message={`確定要讓本隊退出「${race.name}」嗎？`}>退出聯賽</ConfirmButton>
              </form>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
