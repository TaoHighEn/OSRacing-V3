import Link from "next/link";
import { Icon } from "@/components/icons";
import { requireAdmin } from "@/lib/auth";
import { ensureDailyClock } from "@/lib/clock";
import { formatDate, formatWeekdays, nextOccurrence } from "@/lib/dates";
import { sql, type Race } from "@/lib/db";
import { listLeagues } from "@/lib/leagues";
import { createLeagueAction, joinLeagueAction } from "../actions";
import { Empty, FlashMessage, LeagueFields, PageHead, type Flash } from "../shared";

export const dynamic = "force-dynamic";

type Row = Race & { member_count: number; line_count: number; pending_count: number; item_count: number; bye_dates: string[] };

export default async function RacesPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  await ensureDailyClock();
  const [races, leagues] = await Promise.all([
    sql<Row[]>`
      SELECT r.id, r.team_id, r.league_id, r.notify_time, r.name, r.weekdays, r.start_time, r.signup_deadline, r.note, r.active,
        (SELECT count(*)::int FROM race_players rp WHERE rp.race_id = r.id) AS member_count,
        (SELECT count(*)::int FROM race_players rp JOIN players p ON p.id = rp.player_id
          WHERE rp.race_id = r.id AND p.line_user_id IS NOT NULL) AS line_count,
        (SELECT count(*)::int FROM race_join_requests jr WHERE jr.race_id = r.id AND jr.status = 'pending') AS pending_count,
        (SELECT count(*)::int FROM league_items i WHERE i.league_id = r.league_id) AS item_count,
        ARRAY(SELECT b.bye_date::text FROM race_bye_dates b WHERE b.race_id = r.id) AS bye_dates
      FROM races r WHERE r.team_id = ${team.id} ORDER BY r.active DESC, r.id`,
    listLeagues(team.id),
  ]);
  const others = leagues.filter((l) => !l.my_race_id);

  return (
    <>
      <PageHead
        title="聯賽"
        subtitle="聯賽資訊與比賽項目由各隊共用；登記開始、截止時間與成員由各隊自己設定。啟用中的聯賽會出現在本隊 LINE Bot 的聯賽列表。"
      />
      <FlashMessage flash={flash} />

      <h2 style={{ margin: "4px 0 12px" }}>本隊參加的聯賽</h2>
      <section className="card">
        {races.length === 0 ? (
          <Empty icon="🎯">本隊還沒有參加聯賽。可以參加下方其他隊伍建立的聯賽，或建立新的聯賽。</Empty>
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
                        {race.active ? <span className="badge yes">啟用</span> : <span className="badge no">停用</span>}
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
                    <td data-label="下一場">{race.active ? formatDate(nextOccurrence(race.weekdays, race.start_time, race.signup_deadline, race.bye_dates)) : "—"}</td>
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

      <h2 style={{ margin: "4px 0 12px" }}>其他聯賽</h2>
      <section className="card">
        {others.length === 0 ? (
          <Empty icon="📋">沒有其他可參加的聯賽</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table stack-sm">
              <thead>
                <tr><th>聯賽</th><th>時間</th><th>建立者</th><th>參加隊伍</th><th /></tr>
              </thead>
              <tbody>
                {others.map((league) => (
                  <tr key={league.id}>
                    <td data-label="聯賽">
                      <Link className="title" href={`/admin/leagues/${league.id}`} style={{ color: "var(--ink)" }}>{league.name}</Link>
                      <div className="faint">{league.item_count} 個項目{league.note ? `・${league.note}` : ""}</div>
                    </td>
                    <td data-label="時間">
                      <div>{formatWeekdays(league.weekdays)}</div>
                      <div className="faint">{league.start_time} 開賽</div>
                    </td>
                    <td data-label="建立者">{league.creator_name ?? "—"}</td>
                    <td data-label="參加隊伍">{league.team_count}</td>
                    <td data-label="" style={{ textAlign: "right" }}>
                      <form action={joinLeagueAction.bind(null, league.id)}>
                        <button className="sm primary" type="submit">參加</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2><Icon name="plus" size={16} /> 建立聯賽</h2>
            <p>只填聯賽資訊；建立後本隊自動參加，再到「聯賽資訊」新增比賽項目。其他隊伍也能看到並參加。</p>
          </div>
        </div>
        <div className="card-body">
          <form action={createLeagueAction}>
            <LeagueFields />
            <button className="primary" type="submit">建立聯賽</button>
          </form>
        </div>
      </section>
    </>
  );
}
