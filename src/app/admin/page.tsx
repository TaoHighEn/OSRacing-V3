import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { ensureDailyClock, nextAutoSend } from "@/lib/clock";
import { sweepOverdue } from "@/lib/close";
import { formatDate, taipeiNow } from "@/lib/dates";
import { sql } from "@/lib/db";
import { listEventPlayers } from "@/lib/entries";
import { listOpenEvents } from "@/lib/events";
import { listPendingRequests } from "@/lib/memberships";
import { EventCard } from "./event-card";
import { RequestsList } from "./requests-list";
import { listOfficers } from "@/lib/officers";
import { listTeamOpenMatches } from "@/lib/matches";
import { MatchTable } from "@/components/match";
import { Empty, FlashMessage, PageHead, type Flash } from "./shared";

export const dynamic = "force-dynamic";

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  await ensureDailyClock();
  await sweepOverdue();

  const [next, events, requests, [counts], officers, openMatches] = await Promise.all([
    nextAutoSend(team.id),
    listOpenEvents(team.id),
    listPendingRequests(team.id),
    sql<{ players: number; line_players: number; races: number }[]>`
      SELECT (SELECT count(*)::int FROM players WHERE team_id = ${team.id}) AS players,
             (SELECT count(*)::int FROM players WHERE team_id = ${team.id} AND line_user_id IS NOT NULL) AS line_players,
             (SELECT count(*)::int FROM races WHERE team_id = ${team.id} AND active) AS races`,
    listOfficers(team.id),
    listTeamOpenMatches(team.id),
  ]);
  const players = await Promise.all(events.map((e) => listEventPlayers(e.id, e.race_id)));
  const today = taipeiNow().date;
  const current = openMatches.filter((m) => m.match_date === today || m.status === "ready" || m.status === "review");

  return (
    <>
      <PageHead
        title="總覽"
        subtitle={`今天是 ${formatDate(today)}`}
      />
      <FlashMessage flash={flash} />
      {!officers.some((o) => o.reachable) && (
        <div className="alert warn">
          <span>還沒有收得到通知的隊長，新隊員申請、雙方排賽與戰績確認都不會送達。<Link href="/admin/settings">前往設定隊長</Link></span>
        </div>
      )}

      <div className="stats">
        <div className="stat">
          <span className="label">登記中場次</span>
          <span className="value">{events.length}</span>
          <span className="hint">截止後自動封存</span>
        </div>
        <Link href="/admin/requests" className={`stat${requests.length ? " accent" : ""}`} style={{ color: "inherit", textDecoration: "none" }}>
          <span className="label">待審核申請</span>
          <span className="value">{requests.length}</span>
          <span className="hint">{requests.length ? "點此前往審核" : "目前沒有"}</span>
        </Link>
        <div className="stat">
          <span className="label">LINE 已綁定成員</span>
          <span className="value">{counts.line_players}<span className="faint" style={{ fontSize: "1rem" }}> / {counts.players}</span></span>
          <span className="hint">未綁定者收不到通知</span>
        </div>
        <div className="stat">
          <span className="label">下次自動通知</span>
          <span className="value" style={{ fontSize: "1.1rem", paddingTop: 8 }}>
            {next ? `${formatDate(next.date)} ${next.time}` : "未排定"}
          </span>
          <span className="hint">{next ? next.races.join("、") : "需有啟用且有 LINE 成員的聯賽"}</span>
        </div>
      </div>

      {current.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>當日賽事</h2><Link href="/admin/matches">全部賽程 →</Link></div>
          <MatchTable
            matches={current}
            teamId={team.id}
            showLeague
            action={(m) => <a className="button sm primary" href={`/match/${m.sid}`} target="_blank" rel="noreferrer">{m.status === "review" ? "確認戰績" : "開啟當日賽事"}</a>}
          />
        </section>
      )}

      <div className="grid grid-main">
        <div>
          <h2 style={{ margin: "4px 0 12px" }}>登記中</h2>
          {events.length === 0 ? (
            <section className="card">
              <Empty icon="target">
                目前沒有登記中的場次。<br />
                比賽當天到了本隊設定的登記開始時間會自動通知成員，也可到聯賽頁按「立即通知」。
              </Empty>
            </section>
          ) : (
            events.map((event, i) => (
              <EventCard key={event.id} event={event} showRace players={players[i]} backPath="/admin" />
            ))
          )}
        </div>
        <div>
          <h2 style={{ margin: "4px 0 12px" }}>待審核申請</h2>
          <section className="card">
            {requests.length === 0 ? (
              <Empty icon="inbox">沒有待審核的加入申請</Empty>
            ) : (
              <RequestsList requests={requests.slice(0, 6)} backPath="/admin" />
            )}
            {requests.length > 6 && (
              <div className="card-foot"><Link href="/admin/requests">查看全部 {requests.length} 筆 →</Link></div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
