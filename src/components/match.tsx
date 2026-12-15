// 賽程與戰績的共用畫面：隊伍主控台、系統管理、當日賽事頁都用這裡的元件。
import type { ReactNode } from "react";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/dates";
import { LEAGUE_STATUS, type LeagueStatus } from "@/lib/leagues";
import { legPlayers, legScore, MATCH_STATUS, playerWithHandicap, summarizeAwards, teamName, venueText, type Match, type MatchDetail, type MatchGame } from "@/lib/matches";

export function LeagueStatusBadge({ status }: { status: LeagueStatus }) {
  const { label, tone } = LEAGUE_STATUS[status];
  return <span className={`badge ${tone}`}>{label}</span>;
}

export function MatchStatusBadge({ match }: { match: Match }) {
  const { label, tone } = MATCH_STATUS[match.status];
  return <span className={`badge ${tone}`}>{label}</span>;
}

/** 主店地址，點一下開啟地圖。 */
export function Venue({ match }: { match: Pick<Match, "venue_name" | "venue_address"> }) {
  if (!match.venue_address) return <span className="faint">{venueText(match)}</span>;
  return (
    <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(match.venue_address)}`} target="_blank" rel="noreferrer">
      {venueText(match)}
    </a>
  );
}

function Side({ name, won, mine }: { name: string; won: boolean; mine: boolean }) {
  return <span style={{ fontWeight: won || mine ? 750 : 500 }}>{name}</span>;
}

/** 賽程表。teamId：標示本隊；action：每場右側的操作。 */
export function MatchTable({
  matches,
  teamId,
  showLeague,
  action,
}: {
  matches: Match[];
  teamId?: string;
  showLeague?: boolean;
  action?: (match: Match) => ReactNode;
}) {
  return (
    <div className="table-wrap">
      <table className="table stack-sm">
        <thead>
          <tr><th>對戰（主 vs 客）</th><th>日期</th><th>地點（主隊主店）</th><th>狀態</th>{action && <th />}</tr>
        </thead>
        <tbody>
          {matches.map((match) => {
            const played = match.home_wins + match.away_wins > 0;
            return (
              <tr key={match.id}>
                <td data-label="對戰">
                  <div>
                    <Side name={match.home_name} won={match.home_wins > match.away_wins} mine={match.home_team_id === teamId} />{" "}
                    <span className="score">{played ? `${match.home_wins}：${match.away_wins}` : "vs"}</span>{" "}
                    <Side name={match.away_name} won={match.away_wins > match.home_wins} mine={match.away_team_id === teamId} />
                  </div>
                  <div className="faint">
                    {showLeague && `${match.league_name}・`}第 {match.round_no} 輪
                    {teamId && `・本隊${match.home_team_id === teamId ? "主場" : "客場"}`}
                  </div>
                </td>
                <td data-label="日期">
                  <div>{formatDate(match.match_date)}</div>
                  <div className="faint">{match.start_time} 開賽</div>
                </td>
                <td data-label="地點"><Venue match={match} /></td>
                <td data-label="狀態">
                  <MatchStatusBadge match={match} />
                  {match.status === "scheduled" && (
                    <div className="faint">
                      排賽：主隊{match.home_submitted ? "已送出" : "未送出"}、客隊{match.away_submitted ? "已送出" : "未送出"}
                    </div>
                  )}
                </td>
                {action && <td data-label="" style={{ textAlign: "right" }}>{action(match)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 單局某一隊的上場人員與 Award 摘要（唯讀）。 */
function GameSide({ match, game, teamId }: { match: Match; game: MatchGame; teamId: string }) {
  const players = game.players.filter((p) => p.team_id === teamId);
  const awards = summarizeAwards(game.awards, teamId);
  const won = game.winner_team_id === teamId;
  return (
    <div className={`game-side${won ? " won" : ""}`}>
      <div className="row between">
        <b>{teamName(match, teamId)}</b>
        {won && <span className="badge yes">勝</span>}
      </div>
      <div>{players.map(playerWithHandicap).join("、") || <span className="faint">未排</span>}</div>
      {awards.map((a) => (
        <div key={a.label} className="faint"><Icon name="target" size={13} /> {a.label}：{a.awards}</div>
      ))}
    </div>
  );
}

/** 各局的排賽、勝敗與 Award 明細（唯讀）。 */
export function MatchGames({ match, detail }: { match: Match; detail: MatchDetail }) {
  return (
    <ul className="list">
      {detail.games.map((game, i) => (
        <li key={game.item_id}>
          <div className="row between" style={{ marginBottom: 8 }}>
            <b>{i + 1}. {game.name}</b>
            {game.winner_team_id
              ? <span className="faint">勝：{teamName(match, game.winner_team_id)}{legScore(match, game) && `（${legScore(match, game)}）`}</span>
              : <span className="faint">未登記</span>}
          </div>
          {game.legs.length > 1 && (
            <div className="legs" style={{ marginBottom: 8 }}>
              {game.legs.filter((l) => l.state !== "skipped").map((leg) => (
                <div key={leg.game_no} className="faint">
                  {leg.label} {leg.name}：{leg.winner_team_id ? `${teamName(match, leg.winner_team_id)} 勝` : leg.state === "waiting" ? "1:1 時加賽" : "未登記"}
                  {leg.handicaps.length > 0 && `・${[match.home_team_id, match.away_team_id].map((id) => legPlayers(game, leg, id)).filter(Boolean).join(" vs ")}`}
                </div>
              ))}
            </div>
          )}
          <div className="game-sides">
            <GameSide match={match} game={game} teamId={match.home_team_id} />
            <GameSide match={match} game={game} teamId={match.away_team_id} />
          </div>
        </li>
      ))}
    </ul>
  );
}
