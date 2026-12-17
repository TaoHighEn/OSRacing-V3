import Link from "next/link";
import { notFound } from "next/navigation";
import { FlashMessage, type Flash } from "@/app/admin/shared";
import { ConfirmButton } from "@/app/admin/ui";
import { Icon } from "@/components/icons";
import { MatchGames, MatchStatusBadge, Venue } from "@/components/match";
import { formatDate, formatInstant } from "@/lib/dates";
import { matchViewer } from "@/lib/match-access";
import {
  awardLabel,
  getMatchBySid,
  getMatchDetail,
  legPlayers,
  legScore,
  listAwardTypes,
  playerWithHandicap,
  summarizeAwards,
  teamName,
  type Match,
  type MatchGame,
} from "@/lib/matches";
import { confirmMatchAction, saveEntriesAction, submitResultAction, takeScorerAction } from "./actions";
import { MatchForm, type GameView } from "./match-form";
import { SubmitResult } from "./submit-result";

export const dynamic = "force-dynamic";
export const metadata = { title: "當日賽事・飛鏢聯賽" };

/** 給登記表單的一局資料（只傳畫面需要的字串，不含伺服器端的函式）。 */
function gameView(match: Match, game: MatchGame, teamId: string): GameView {
  const opponent = teamId === match.home_team_id ? match.away_team_id : match.home_team_id;
  const names = (id: string) => game.players.filter((p) => p.team_id === id).map(playerWithHandicap).join("、") || "未排";
  const mine = [...new Map(game.players.filter((p) => p.team_id === teamId && p.player_id).map((p) => [p.player_id!, p])).values()];
  return {
    item_id: game.item_id,
    name: game.name,
    home_players: names(match.home_team_id),
    away_players: names(match.away_team_id),
    legs: game.legs.map((leg) => ({
      game_no: leg.game_no,
      label: leg.label,
      name: leg.name,
      players: leg.handicaps.length > 0 ? [match.home_team_id, match.away_team_id].map((id) => legPlayers(game, leg, id)).filter(Boolean).join(" vs ") : "",
    })),
    winners: game.legs.map((leg) => leg.winner_team_id),
    my_players: mine.map((p) => ({ id: p.player_id!, label: p.label })),
    my_awards: game.awards
      .filter((a) => a.team_id === teamId)
      .map((a) => ({ id: a.id, player_id: a.player_id, text: `${awardLabel(a)}${a.times > 1 ? ` ×${a.times}` : ""}` })),
    theirs: summarizeAwards(game.awards, opponent),
  };
}

/** 浮動視窗裡的簡易結果：比分、每局勝隊、雙方 Award。 */
function ResultSummary({ match, games }: { match: Match; games: MatchGame[] }) {
  return (
    <>
      <div className="scoreline"><span>{match.home_name}</span><b>{match.home_wins}：{match.away_wins}</b><span>{match.away_name}</span></div>
      {games.map((game, i) => {
        const awards = [match.home_team_id, match.away_team_id].flatMap((id) =>
          summarizeAwards(game.awards, id).map((a) => ({ ...a, key: `${id}-${a.label}`, team: teamName(match, id) })),
        );
        return (
          <div key={game.item_id} className="result-row">
            <div className="row between"><b>{i + 1}. {game.name}</b><span className="badge yes">勝：{teamName(match, game.winner_team_id)}{legScore(match, game) && `（${legScore(match, game)}）`}</span></div>
            {game.legs.length > 1 && (
              <div className="faint">
                {game.legs.filter((l) => l.state === "done").map((l) => `${l.label} ${l.name}：${teamName(match, l.winner_team_id)}`).join("、")}
              </div>
            )}
            {awards.length === 0 ? <div className="faint">沒有 Award</div> : awards.map((a) => <div key={a.key} className="muted">{a.team} {a.label}：{a.awards}</div>)}
          </div>
        );
      })}
    </>
  );
}

/** 當日賽事：兩隊共用同一個 sid。登記、確認都在這一頁；沒有身分的人只能瀏覽。 */
export default async function MatchPage({ params, searchParams }: { params: Promise<{ sid: string }>; searchParams: Promise<Flash> }) {
  const { sid } = await params;
  const flash = await searchParams;
  const match = await getMatchBySid(sid);
  if (!match) notFound();
  const viewer = await matchViewer(match);
  const [detail, types] = await Promise.all([getMatchDetail(match, viewer), listAwardTypes()]);

  const editable = viewer !== null && (match.status === "ready" || match.status === "review");
  const done = match.home_wins + match.away_wins;
  const confirmed = (teamId: string) => detail.confirmed_teams.includes(teamId);

  return (
    <main className="public">
      <div className="hero">
        <div className="inner">
          <div className="kicker">{match.league_name}・第 {match.round_no} 輪</div>
          <h1 className="scoreline">
            <span>{match.home_name}</span>
            <b>{match.home_wins}：{match.away_wins}</b>
            <span>{match.away_name}</span>
          </h1>
          <div className="event-meta">
            <span><Icon name="calendar" size={15} />{formatDate(match.match_date)}</span>
            <span><Icon name="target" size={15} />{match.start_time} 開賽</span>
            <span><Icon name="flag" size={15} />主隊 {match.home_name}</span>
          </div>
        </div>
      </div>

      <div className="sheet">
        <FlashMessage flash={flash} />
        <div className="public-card">
          <div className="row between">
            <MatchStatusBadge match={match} />
            <span className="faint">已登記 {done} / {match.games_total} 局</span>
          </div>
          <div className="venue-line" style={{ marginTop: 10 }}><Icon name="pin" size={16} /> <Venue match={match} /></div>
          <div className="muted" style={{ marginTop: 8 }}>
            {viewer ? (
              <>你代表 <b>{teamName(match, viewer)}</b>{editable && <>・勝敗由 <b>{teamName(match, match.scorer_team_id)}</b> 登記</>}</>
            ) : (
              <>目前只能瀏覽。隊長請從 LINE 通知開啟，或<Link href="/">登入隊伍主控台</Link>。</>
            )}
          </div>
          {editable && match.scorer_team_id !== viewer && (
            <form action={takeScorerAction.bind(null, sid)} style={{ marginTop: 10 }}>
              <button type="submit" className="sm">改由本隊登記勝敗</button>
            </form>
          )}
        </div>

        {match.status === "scheduled" && (
          <div className="public-card">
            <h2 style={{ marginBottom: 8 }}>等待兩隊送出排賽</h2>
            <div className="muted">
              {match.home_name}：{match.home_submitted ? "已送出" : "尚未送出"}<br />
              {match.away_name}：{match.away_submitted ? "已送出" : "尚未送出"}
            </div>
            <p className="faint" style={{ marginTop: 10 }}>兩隊都送出後，才會顯示雙方名單並開始登記。</p>
          </div>
        )}

        {match.status === "review" && (
          <div className="public-card">
            <h2 style={{ marginBottom: 8 }}>請雙方隊長確認戰績</h2>
            <div className="muted">
              戰績已於 {match.submitted_at && formatInstant(match.submitted_at)} 上傳系統管理員。確認前仍可更正下方內容：更正 Award，已確認的一方要重新確認；更正勝敗，需要重新送出戰績。
            </div>
            <div className="row" style={{ margin: "12px 0" }}>
              {[match.home_team_id, match.away_team_id].map((id) => (
                <span key={id} className={`badge ${confirmed(id) ? "yes" : "pending"}`}>{teamName(match, id)} {confirmed(id) ? "已確認" : "待確認"}</span>
              ))}
            </div>
            {viewer && !confirmed(viewer) && (
              <form action={confirmMatchAction.bind(null, sid, match.revision)}>
                <ConfirmButton className="primary" message="確定同意這場的勝敗與 Award 明細嗎？雙方都同意後就不能再修改，有疑問需洽系統管理員。">
                  <Icon name="check" size={16} /> 同意戰績（{match.home_wins}：{match.away_wins}）
                </ConfirmButton>
              </form>
            )}
          </div>
        )}

        {match.status === "confirmed" && (
          <div className="public-card">
            <h2 style={{ marginBottom: 8 }}>已列入歷史賽事</h2>
            <div className="muted">
              雙方已於 {match.confirmed_at && formatInstant(match.confirmed_at)} 確認，結果不能再修改或重新上傳。如有疑問，請洽系統管理員說明。
            </div>
          </div>
        )}

        {(match.status === "review" || match.status === "confirmed" || (match.status === "ready" && !editable)) && (
          <div className="public-card flush">
            <h2>勝敗與 Award 明細</h2>
            <MatchGames match={match} detail={detail} />
          </div>
        )}

        {editable && (
          <>
            {match.status === "review" && <div className="group-label">更正戰績</div>}
            <MatchForm
              key={match.revision}
              action={saveEntriesAction.bind(null, sid)}
              home={{ id: match.home_team_id, name: match.home_name }}
              away={{ id: match.away_team_id, name: match.away_name }}
              scorer={match.scorer_team_id === viewer}
              games={detail.games.map((game) => gameView(match, game, viewer))}
              types={types}
              footer={match.status === "ready" && (
              <div className="public-card">
                <h2 style={{ marginBottom: 8 }}>送出戰績</h2>
                {match.scorer_team_id !== viewer ? (
                  <div className="muted">本隊 Award 按「儲存」後會暫存。勝敗全部登記完，由 <b>{teamName(match, match.scorer_team_id)}</b> 的隊長送出。</div>
                ) : done < match.games_total ? (
                  <div className="muted">目前的內容只是暫存，還有 <b>{match.games_total - done}</b> 局沒有登記勝敗，全部登記完才能送出。</div>
                ) : (
                  <>
                    <div className="muted" style={{ marginBottom: 12 }}>勝敗已全部登記，目前只是暫存。確認雙方的 Award 也都填好後再送出。</div>
                    <SubmitResult action={submitResultAction.bind(null, sid, match.revision)}>
                      <ResultSummary match={match} games={detail.games} />
                    </SubmitResult>
                  </>
                )}
              </div>
              )}
            />
            <p className="footnote">
              勝敗與 Award 選好後按「儲存」，不用照順序登記，送出前都可以更正。
              <br /><Link href={`/match/${sid}`}>重新整理</Link>可看到對方剛登記的內容。
            </p>
          </>
        )}
      </div>
    </main>
  );
}
