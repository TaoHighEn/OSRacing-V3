import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { LeagueStatusBadge, MatchTable, Venue } from "@/components/match";
import { requireAdmin } from "@/lib/auth";
import { sweepOverdue } from "@/lib/close";
import { eventDeadline, formatDate, formatWeekdays } from "@/lib/dates";
import { playerLabel, sql, type Race } from "@/lib/db";
import { getLeague } from "@/lib/leagues";
import { listRaceMatches } from "@/lib/matches";
import { listEventPlayers } from "@/lib/entries";
import { listRaceEvents } from "@/lib/events";
import { listPendingRequests } from "@/lib/memberships";
import { leaveLeagueAction, openMatchAction, sendNext, setRacePlayers, updateRaceSettings } from "../../actions";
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

  const [players, events, requests, league, matches] = await Promise.all([
    sql<PlayerRow[]>`
      SELECT p.id, p.name, p.nickname, p.line_user_id, p.line_followed,
             EXISTS (SELECT 1 FROM race_players rp WHERE rp.race_id = ${id} AND rp.player_id = p.id) AS bound
      FROM players p WHERE p.team_id = ${team.id} ORDER BY p.name, p.id`,
    listRaceEvents(team.id, id),
    listPendingRequests(team.id).then((all) => all.filter((r) => r.race_id === id)),
    getLeague(race.league_id),
    listRaceMatches(team.id, race.league_id),
  ]);
  if (!league) notFound();
  const eventPlayers = await Promise.all(events.map((e) => (e.closed_at ? Promise.resolve(undefined) : listEventPlayers(e.id, e.race_id))));
  // 還沒截止的最近一場，也就是「立即通知」會發送的那一場。
  const next = league.status === "active"
    ? matches.find((m) => eventDeadline(m.match_date, race.start_time, race.signup_deadline) > new Date())
    : undefined;
  const members = players.filter((p) => p.bound);
  const reachable = members.filter((p) => p.line_user_id && p.line_followed).length;
  const path = `/admin/races/${id}`;

  return (
    <>
      <PageHead
        crumb={<Link href="/admin/races">聯賽</Link>}
        title={<>{race.name} <LeagueStatusBadge status={league.status} /> {!race.active && <span className="badge no">停用</span>}</>}
        subtitle={`${formatWeekdays(race.weekdays)} ${race.start_time} 開賽・本隊 ${race.notify_time} 開始登記、${race.signup_deadline ?? "開賽前 30 分鐘"}截止${race.note ? `・${race.note}` : ""}`}
        actions={<Link className="button" href={`/admin/leagues/${race.league_id}`}><Icon name="target" size={15} /> 聯賽資訊與項目</Link>}
      />
      <FlashMessage flash={flash} />

      {matches.length > 0 && (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>本隊賽程（{matches.length}）</h2>
              <p>賽程固定不能更換。從本隊聯賽成員中排定上場人員（未回覆的也可以先排，畫面會標示每個人的回覆），送出後等對手也送出，系統會把雙方排賽傳給兩隊隊長。</p>
            </div>
          </div>
          <MatchTable
            matches={matches}
            teamId={team.id}
            action={(m) => (
              <div className="row nowrap" style={{ justifyContent: "flex-end" }}>
                {m.status === "scheduled" && league.status === "active" && (
                  <form action={openMatchAction.bind(null, m.id)}><button type="submit" className="sm">登記與排賽</button></form>
                )}
                <a className="button sm" href={`/match/${m.sid}`} target="_blank" rel="noreferrer">{m.status === "confirmed" ? "明細" : "當日賽事"}</a>
              </div>
            )}
          />
        </section>
      )}

      <div className="grid grid-main">
        <div>
          {next ? (
            <section className="card">
              <div className="card-head">
                <div>
                  <h2>下一場：{formatDate(next.match_date)} {next.home_name}（主） vs {next.away_name}（客）</h2>
                  <p className="venue-line"><Icon name="pin" size={15} /> <Venue match={next} /></p>
                  <p>系統會在比賽當天 {race.notify_time}（本隊的登記開始時間）自動透過本隊 LINE 通知成員。也可以現在立即通知。</p>
                </div>
              </div>
              <div className="card-foot">
                <form action={sendNext.bind(null, id)}>
                  <ConfirmButton className="primary" message={`確定要把 ${formatDate(next.match_date)} 的比賽通知發送給 ${reachable} 位成員嗎？（每位成員計一則訊息額度）`}>
                    <Icon name="send" size={16} /> 立即通知 {reachable} 位成員
                  </ConfirmButton>
                </form>
                {reachable < members.length && (
                  <span className="faint">另有 {members.length - reachable} 位成員未綁定 LINE 或已封鎖 Bot，收不到通知</span>
                )}
              </div>
            </section>
          ) : (
            <section className="card">
              <Empty icon="calendar">
                {league.status === "pending"
                  ? "等待系統管理員開賽。開賽後會產生固定賽程，並在比賽當天自動通知成員。"
                  : league.status === "finished" ? "聯賽已完賽" : "沒有即將進行的賽事"}
              </Empty>
            </section>
          )}

          <h2 style={{ margin: "4px 0 12px" }}>近期場次</h2>
          {events.length === 0 ? (
            <section className="card"><Empty icon="calendar">尚未產生場次</Empty></section>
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

          {league.status === "pending" && <section className="card danger-zone">
            <div className="card-head">
              <div>
                <h2>退出聯賽</h2>
                <p>刪除本隊在這個聯賽的成員、加入申請與尚未截止的場次；已封存的名單保留。聯賽本身保留給其他隊伍。開賽後就不能退出。</p>
              </div>
            </div>
            <div className="card-foot">
              <form action={leaveLeagueAction.bind(null, id)}>
                <ConfirmButton className="danger" message={`確定要讓本隊退出「${race.name}」嗎？`}>退出聯賽</ConfirmButton>
              </form>
            </div>
          </section>}
        </div>
      </div>
    </>
  );
}
