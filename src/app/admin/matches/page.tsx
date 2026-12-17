import { Icon } from "@/components/icons";
import { MatchTable } from "@/components/match";
import { requireAdmin } from "@/lib/auth";
import { formatDate, taipeiNow } from "@/lib/dates";
import { listTeamHistory, listTeamOpenMatches, type Match } from "@/lib/matches";
import { openMatchAction } from "../actions";
import { Empty, FlashMessage, PageHead, type Flash } from "../shared";

export const dynamic = "force-dynamic";

/** 排賽（送出後到對手送出前仍可修改）與當日賽事連結。 */
function MatchActions({ match }: { match: Match }) {
  return (
    <div className="row nowrap" style={{ justifyContent: "flex-end" }}>
      {match.status === "scheduled" && (
        <form action={openMatchAction.bind(null, match.id)}><button type="submit" className="sm">登記與排賽</button></form>
      )}
      <a className="button sm" href={`/match/${match.sid}`} target="_blank" rel="noreferrer">
        <Icon name="link" size={14} /> {match.status === "confirmed" ? "明細" : "當日賽事"}
      </a>
    </div>
  );
}

export default async function TeamMatchesPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  const today = taipeiNow().date;
  const [open, history] = await Promise.all([listTeamOpenMatches(team.id), listTeamHistory(team.id)]);
  const current = open.filter((m) => m.match_date === today || m.status === "ready" || m.status === "review" || m.match_date < today);
  const upcoming = open.filter((m) => !current.includes(m));
  const actions = (match: Match) => <MatchActions match={match} />;

  return (
    <>
      <PageHead title="賽程" subtitle="開賽後由系統產生的固定賽程。當日賽事連結由兩隊共用，隊長在裡面登記勝敗、Award 並確認戰績。" />
      <FlashMessage flash={flash} />

      <section className="card">
        <div className="card-head"><h2>當日賽事與待處理（{formatDate(today)}）</h2></div>
        {current.length === 0 ? <Empty icon="target">今天沒有賽事，也沒有待確認的戰績</Empty> : <MatchTable matches={current} teamId={team.id} showLeague action={actions} />}
      </section>

      <section className="card">
        <div className="card-head"><h2>接下來的賽事（{upcoming.length}）</h2></div>
        {upcoming.length === 0 ? <Empty icon="calendar">沒有排定的賽事。聯賽開賽後會出現在這裡。</Empty> : <MatchTable matches={upcoming} teamId={team.id} showLeague action={actions} />}
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>歷史賽事（{history.length}）</h2>
            <p>雙方隊長都確認過的戰績，不能再修改。如有疑問請洽系統管理員。</p>
          </div>
        </div>
        {history.length === 0 ? <Empty icon="list">還沒有歷史賽事</Empty> : <MatchTable matches={history} teamId={team.id} showLeague action={actions} />}
      </section>
    </>
  );
}
