import Link from "next/link";
import { notFound } from "next/navigation";
import { LeagueStatusBadge, MatchTable } from "@/components/match";
import { requireAdmin } from "@/lib/auth";
import { formatWeekdays } from "@/lib/dates";
import { getLeague, listItems, listLeagueTeams } from "@/lib/leagues";
import { formatLabel, listLeagueMatches } from "@/lib/matches";
import { joinLeagueAction } from "../../actions";
import { Empty, FlashMessage, PageHead, type Flash } from "../../shared";

export const dynamic = "force-dynamic";

/** 聯賽資訊（唯讀）。建立、賽制與開賽都由系統管理員負責。 */
export default async function LeaguePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const { id } = await params;
  const league = await getLeague(id);
  if (!league) notFound();
  const flash = await searchParams;
  const [items, teams, matches] = await Promise.all([listItems(id), listLeagueTeams(id), listLeagueMatches(id)]);
  const mine = teams.find((t) => t.team_id === team.id);

  return (
    <>
      <PageHead
        crumb={<Link href="/admin/races">聯賽</Link>}
        title={<>{league.name} <LeagueStatusBadge status={league.status} /></>}
        subtitle={`${formatWeekdays(league.weekdays)} ${league.start_time} 開賽${league.format ? `・${formatLabel(league.format)}` : ""}${league.note ? `・${league.note}` : ""}`}
        actions={
          mine ? (
            <Link className="button" href={`/admin/races/${mine.race_id}`}>本隊的登記與成員</Link>
          ) : league.status === "pending" ? (
            <form action={joinLeagueAction.bind(null, id)}><button className="primary" type="submit">本隊參加</button></form>
          ) : undefined
        }
      />
      <FlashMessage flash={flash} />

      <div className="grid grid-2">
        <section className="card">
          <div className="card-head"><h2>比賽項目（{items.length}）</h2></div>
          {items.length === 0 ? (
            <div className="card-body faint">系統管理員還沒有新增比賽項目</div>
          ) : (
            <ul className="list compact">
              {items.map((item, i) => (
                <li key={item.id} className="row between"><span>{i + 1}. {item.name}</span><span className="faint">{item.slots} 人</span></li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <div className="card-head"><h2>參加隊伍（{teams.length}）</h2></div>
          {teams.length === 0 ? (
            <div className="card-body faint">還沒有隊伍參加</div>
          ) : (
            <ul className="list compact">
              {teams.map((t) => <li key={t.race_id}>{t.team_name}{t.team_id === team.id && <span className="faint">（本隊）</span>}</li>)}
            </ul>
          )}
        </section>
      </div>

      <section className="card">
        <div className="card-head"><h2>完整賽程（{matches.length}）</h2></div>
        {matches.length === 0 ? <Empty icon="calendar">聯賽尚未開賽，開賽後由系統產生賽程</Empty> : <MatchTable matches={matches} teamId={team.id} />}
      </section>
    </>
  );
}
