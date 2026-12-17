import Link from "next/link";
import { LeagueStatusBadge } from "@/components/match";
import { requireAdmin } from "@/lib/auth";
import { ensureDailyClock } from "@/lib/clock";
import { formatDate, formatWeekdays, taipeiNow } from "@/lib/dates";
import { sql, type Race } from "@/lib/db";
import { listLeagues, type LeagueStatus } from "@/lib/leagues";
import { joinLeagueAction } from "../actions";
import { Empty, FlashMessage, PageHead, type Flash } from "../shared";

export const dynamic = "force-dynamic";

type Row = Race & {
  status: LeagueStatus;
  member_count: number;
  line_count: number;
  pending_count: number;
  item_count: number;
  next_date: string | null;
};

export default async function RacesPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  await ensureDailyClock();
  const [races, leagues] = await Promise.all([
    sql<Row[]>`
      SELECT r.id, r.team_id, r.league_id, r.notify_time, r.name, r.weekdays, r.start_time, r.signup_deadline, r.note, r.active, l.status,
        (SELECT count(*)::int FROM race_players rp WHERE rp.race_id = r.id) AS member_count,
        (SELECT count(*)::int FROM race_players rp JOIN players p ON p.id = rp.player_id
          WHERE rp.race_id = r.id AND p.line_user_id IS NOT NULL) AS line_count,
        (SELECT count(*)::int FROM race_join_requests jr WHERE jr.race_id = r.id AND jr.status = 'pending') AS pending_count,
        (SELECT count(*)::int FROM league_items i WHERE i.league_id = r.league_id) AS item_count,
        (SELECT min(d.match_date)::text FROM league_rounds d JOIN league_matches m ON m.round_id = d.id
          WHERE d.league_id = r.league_id AND r.team_id IN (m.home_team_id, m.away_team_id) AND d.match_date >= ${taipeiNow().date}) AS next_date
      FROM races r JOIN leagues l ON l.id = r.league_id
      WHERE r.team_id = ${team.id} ORDER BY (l.status = 'finished'), r.active DESC, r.id`,
    listLeagues(team.id),
  ]);
  // 只有待開賽的聯賽可以加入。
  const joinable = leagues.filter((l) => !l.my_race_id && l.status === "pending");

  return (
    <>
      <PageHead
        title="聯賽"
        subtitle="聯賽由系統管理員建立與開賽。本隊可以參加待開賽的聯賽，並設定自己的登記時間、聯賽成員與出賽人員。"
      />
      <FlashMessage flash={flash} />

      <h2 style={{ margin: "4px 0 12px" }}>本隊參加的聯賽</h2>
      <section className="card">
        {races.length === 0 ? (
          <Empty icon="target">本隊還沒有參加聯賽，可以從下方待開賽的聯賽加入。</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table stack-sm">
              <thead>
                <tr><th>聯賽</th><th>時間</th><th>本隊登記</th><th>成員</th><th>下一場</th><th /></tr>
              </thead>
              <tbody>
                {races.map((race) => (
                  <tr key={race.id} className="link-row">
                    <td data-label="聯賽">
                      <Link className="title" href={`/admin/races/${race.id}`} style={{ color: "var(--ink)" }}>{race.name}</Link>
                      <div className="row" style={{ marginTop: 2 }}>
                        <LeagueStatusBadge status={race.status} />
                        {!race.active && <span className="badge no">本隊停用</span>}
                        <span className="badge">{race.item_count} 個項目</span>
                        {race.pending_count > 0 && <span className="badge pending">{race.pending_count} 筆申請</span>}
                      </div>
                    </td>
                    <td data-label="時間">
                      <div>{formatWeekdays(race.weekdays)}</div>
                      <div className="faint">{race.start_time} 開賽</div>
                    </td>
                    <td data-label="本隊登記">
                      <div>{race.notify_time} 開始</div>
                      <div className="faint">截止 {race.signup_deadline ?? "開賽前 30 分"}</div>
                    </td>
                    <td data-label="成員">
                      <b>{race.member_count}</b>
                      <div className="faint">{race.line_count} 位已綁 LINE</div>
                    </td>
                    <td data-label="下一場">{race.next_date ? formatDate(race.next_date) : "—"}</td>
                    <td data-label="" style={{ textAlign: "right" }}>
                      <Link className="button sm" href={`/admin/races/${race.id}`}>管理</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <h2 style={{ margin: "4px 0 12px" }}>可以加入的聯賽（待開賽）</h2>
      <section className="card">
        {joinable.length === 0 ? (
          <Empty icon="note">目前沒有待開賽的聯賽可以加入</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table stack-sm">
              <thead>
                <tr><th>聯賽</th><th>時間</th><th>已參加隊伍</th><th /></tr>
              </thead>
              <tbody>
                {joinable.map((league) => (
                  <tr key={league.id}>
                    <td data-label="聯賽">
                      <Link className="title" href={`/admin/leagues/${league.id}`} style={{ color: "var(--ink)" }}>{league.name}</Link>
                      <div className="faint">{league.item_count} 個項目{league.note ? `・${league.note}` : ""}</div>
                    </td>
                    <td data-label="時間">
                      <div>{formatWeekdays(league.weekdays)}</div>
                      <div className="faint">{league.start_time} 開賽</div>
                    </td>
                    <td data-label="已參加隊伍">{league.team_count}</td>
                    <td data-label="" style={{ textAlign: "right" }}>
                      <form action={joinLeagueAction.bind(null, league.id)}>
                        <button className="sm primary" type="submit">加入聯賽</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
