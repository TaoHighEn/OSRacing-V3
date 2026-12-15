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
  type AwardType,
  type Match,
  type MatchGame,
  type MatchLeg,
} from "@/lib/matches";
import { addAwardAction, confirmMatchAction, recordGameAction, removeAwardAction, submitResultAction, takeScorerAction } from "./actions";
import { AwardForm } from "./award-form";
import { SubmitResult } from "./submit-result";

export const dynamic = "force-dynamic";
export const metadata = { title: "當日賽事・飛鏢聯賽" };

/** 登記一場的勝敗。只有負責登記的隊伍看得到按鈕。 */
function WinnerForm({ match, game, leg }: { match: Match; game: MatchGame; leg: MatchLeg }) {
  return (
    <form action={recordGameAction.bind(null, match.sid, game.item_id)} className="winner">
      <input type="hidden" name="game_no" value={leg.game_no} />
      {[match.home_team_id, match.away_team_id].map((id) => (
        <button
          key={id}
          type="submit"
          name="winner"
          value={id}
          className={leg.winner_team_id === id ? "success" : undefined}
          aria-pressed={leg.winner_team_id === id}
        >
          {leg.winner_team_id === id && <Icon name="check" size={15} />} {teamName(match, id)} 勝
        </button>
      ))}
      {leg.winner_team_id && <button type="submit" name="winner" value="" className="sm ghost">清除</button>}
    </form>
  );
}

const LEG_STATE_TEXT: Record<MatchLeg["state"], string> = {
  done: "",
  open: "",
  waiting: "前兩場 1:1 時才加賽",
  skipped: "不用加賽",
};

/** 一局有多場時，每一場的選手讓分與勝敗。 */
function Legs({ match, game, scorer }: { match: Match; game: MatchGame; scorer: boolean }) {
  return (
    <div className="legs">
      {game.legs.map((leg) => (
        <div key={leg.game_no} className={`leg leg-${leg.state}`}>
          <div className="row between">
            <b>{leg.label}：{leg.name}</b>
            {leg.winner_team_id ? <span className="badge yes">勝：{teamName(match, leg.winner_team_id)}</span>
              : LEG_STATE_TEXT[leg.state] ? <span className="faint">{LEG_STATE_TEXT[leg.state]}</span> : <span className="badge pending">未登記</span>}
          </div>
          {leg.handicaps.length > 0 && leg.state !== "skipped" && (
            <div className="faint">
              {[match.home_team_id, match.away_team_id].map((id) => legPlayers(game, leg, id)).filter(Boolean).join(" vs ")}
            </div>
          )}
          {scorer && (leg.state === "open" || leg.state === "done") && <WinnerForm match={match} game={game} leg={leg} />}
        </div>
      ))}
    </div>
  );
}

/** 本隊這一局每位上場隊員的 Award，各自獨立紀錄。 */
function MyAwards({ match, game, teamId, types }: { match: Match; game: MatchGame; teamId: string; types: AwardType[] }) {
  const players = [...new Map(game.players.filter((p) => p.team_id === teamId && p.player_id).map((p) => [p.player_id!, p])).values()];
  if (players.length === 0) return <div className="faint">本隊這一局沒有排人</div>;
  return (
    <div className="stack" style={{ gap: 12 }}>
      {players.map((player) => (
        <div key={player.player_id} className="award-player">
          <div className="row">
            <b>{player.label}</b>
            {game.awards
              .filter((a) => a.team_id === teamId && a.player_id === player.player_id)
              .map((award) => (
                <form key={award.id} action={removeAwardAction.bind(null, match.sid, game.item_id, award.id)}>
                  <button type="submit" className="award-tag" aria-label={`移除 ${player.label} 的 ${awardLabel(award)}`}>
                    {awardLabel(award)}{award.times > 1 && ` ×${award.times}`} <Icon name="x" size={12} />
                  </button>
                </form>
              ))}
          </div>
          <AwardForm action={addAwardAction.bind(null, match.sid, game.item_id)} playerId={player.player_id!} playerName={player.label} types={types} />
        </div>
      ))}
    </div>
  );
}

function EditableGame({ match, game, index, teamId, types }: { match: Match; game: MatchGame; index: number; teamId: string; types: AwardType[] }) {
  const opponent = teamId === match.home_team_id ? match.away_team_id : match.home_team_id;
  const theirs = summarizeAwards(game.awards, opponent);
  const names = (id: string) => game.players.filter((p) => p.team_id === id).map(playerWithHandicap).join("、") || "未排";
  const multi = game.legs.length > 1;
  const score = legScore(match, game);
  return (
    <div className="public-card" id={`game-${game.item_id}`}>
      <div className="row between">
        <h2>{index + 1}. {game.name}</h2>
        {game.winner_team_id ? <span className="badge yes">勝：{teamName(match, game.winner_team_id)}{score && `（${score}）`}</span>
          : <span className="badge pending">{score && score !== "0：0" ? `進行中 ${score}` : "未登記"}</span>}
      </div>
      <div className="muted" style={{ margin: "6px 0 12px" }}>
        {match.home_name}：{names(match.home_team_id)}<br />
        {match.away_name}：{names(match.away_team_id)}
      </div>
      {multi ? <Legs match={match} game={game} scorer={match.scorer_team_id === teamId} />
        : match.scorer_team_id === teamId && <WinnerForm match={match} game={game} leg={game.legs[0]} />}
      <div className="group-label">本隊 Award</div>
      <MyAwards match={match} game={game} teamId={teamId} types={types} />
      {theirs.length > 0 && (
        <>
          <div className="group-label">對方 Award</div>
          {theirs.map((a) => <div key={a.label} className="muted">{a.label}：{a.awards}</div>)}
        </>
      )}
    </div>
  );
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
          <div className="kicker">🎯 {match.league_name}・第 {match.round_no} 輪</div>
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
          <div style={{ marginTop: 10 }}>📍 <Venue match={match} /></div>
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
            {detail.games.map((game, i) => (
              <EditableGame key={game.item_id} match={match} game={game} index={i} teamId={viewer} types={types} />
            ))}
            {match.status === "ready" && (
              <div className="public-card">
                <h2 style={{ marginBottom: 8 }}>送出戰績</h2>
                {match.scorer_team_id !== viewer ? (
                  <div className="muted">本隊 Award 登記後會自動儲存。勝敗全部登記完，由 <b>{teamName(match, match.scorer_team_id)}</b> 的隊長送出。</div>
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
            <p className="footnote">
              不用照順序登記，送出前都可以更正。
              <br /><Link href={`/match/${sid}`}>重新整理</Link>可看到對方剛登記的內容。
            </p>
          </>
        )}
      </div>
    </main>
  );
}
