import Link from "next/link";
import { notFound } from "next/navigation";
import { FlashMessage, PageHead, type Flash } from "@/app/admin/shared";
import { ConfirmButton } from "@/app/admin/ui";
import { Icon } from "@/components/icons";
import { MatchGames, MatchStatusBadge, Venue } from "@/components/match";
import { formatDate, formatInstant } from "@/lib/dates";
import { getMatch, getMatchDetail } from "@/lib/matches";
import { requireSystemAdmin } from "@/lib/system";
import { resendMatchNoticeAction, returnLineupAction } from "../../../actions";

export const dynamic = "force-dynamic";

export default async function SystemMatchPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Flash> }) {
  await requireSystemAdmin();
  const { id } = await params;
  const match = await getMatch(id);
  if (!match) notFound();
  const flash = await searchParams;
  const detail = await getMatchDetail(match, "all");
  const recorded = detail.games.some((g) => g.winner_team_id || g.awards.length > 0);
  const sides = [
    { id: match.home_team_id, name: match.home_name, role: "主隊", submitted: match.home_submitted },
    { id: match.away_team_id, name: match.away_name, role: "客隊", submitted: match.away_submitted },
  ];

  return (
    <>
      <PageHead
        crumb={<Link href={`/system/leagues/${match.league_id}`}>{match.league_name}</Link>}
        title={<>{match.home_name} <span className="score">{match.home_wins}：{match.away_wins}</span> {match.away_name}</>}
        subtitle={`第 ${match.round_no} 輪・${formatDate(match.match_date)} ${match.start_time} 開賽`}
        actions={<a className="button" href={`/match/${match.sid}`} target="_blank" rel="noreferrer"><Icon name="link" size={15} /> 當日賽事頁</a>}
      />
      <FlashMessage flash={flash} />

      <div className="grid grid-main">
        <section className="card">
          <div className="card-head"><h2>排賽、勝敗與 Award</h2><MatchStatusBadge match={match} /></div>
          <MatchGames match={match} detail={detail} />
        </section>

        <div>
          <section className="card">
            <div className="card-head"><h2>進度</h2></div>
            <div className="card-body stack">
              <div>地點：<Venue match={match} /></div>
              <div>雙方排賽交換：{match.lineups_exchanged_at ? formatInstant(match.lineups_exchanged_at) : "尚未"}</div>
              <div>戰績上傳：{match.submitted_at ? formatInstant(match.submitted_at) : "尚未"}</div>
              <div>列入歷史賽事：{match.confirmed_at ? formatInstant(match.confirmed_at) : "尚未"}</div>
            </div>
            {(match.status === "ready" || match.status === "review") && (
              <div className="card-foot">
                <form action={resendMatchNoticeAction.bind(null, match.id)}>
                  <ConfirmButton className="sm" message="確定要透過各隊 LINE 重新通知隊長、副隊長嗎？（計入各隊的訊息額度）">
                    <Icon name="send" size={14} /> {match.status === "ready" ? "重新傳送雙方排賽" : "重新請未確認的隊伍確認"}
                  </ConfirmButton>
                </form>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head"><h2>兩隊</h2></div>
            <ul className="list">
              {sides.map((s) => (
                <li key={s.id}>
                  <div className="row between">
                    <span><Link href={`/system/teams/${s.id}`}><b>{s.name}</b></Link> <span className="faint">{s.role}</span></span>
                    <span className="row">
                      <span className={`badge ${s.submitted ? "yes" : "no"}`}>{s.submitted ? "已送排賽" : "未送排賽"}</span>
                      {match.status !== "scheduled" && match.status !== "ready" && (
                        <span className={`badge ${detail.confirmed_teams.includes(s.id) ? "yes" : "pending"}`}>
                          {detail.confirmed_teams.includes(s.id) ? "已確認戰績" : "待確認戰績"}
                        </span>
                      )}
                    </span>
                  </div>
                  {s.submitted && !recorded && (match.status === "scheduled" || match.status === "ready") && (
                    <form action={returnLineupAction.bind(null, match.id, s.id)} style={{ marginTop: 8 }}>
                      <ConfirmButton className="sm" message={`確定要退回「${s.name}」的排賽嗎？該隊需要修改後重新送出，才能開始登記。`}>退回排賽</ConfirmButton>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </>
  );
}
