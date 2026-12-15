"use client";

// 當日賽事的登記表單：勝敗與本隊 Award 先在畫面上選好，最後按一次「儲存」一起寫入。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Icon } from "@/components/icons";
import { gameStates, itemWinner, type GameState } from "@/lib/item-games";

type Team = { id: string; name: string };
type AwardType = { code: string; needs_value: boolean; has_count: boolean };

export type LegView = { game_no: number; label: string; name: string; players: string };
export type GameView = {
  item_id: string;
  name: string;
  /** 各隊上場人員（含讓分），已組好字串。 */
  home_players: string;
  away_players: string;
  legs: LegView[];
  /** 目前已儲存的各場勝隊。 */
  winners: (string | null)[];
  my_players: { id: string; label: string }[];
  my_awards: { id: string; player_id: string | null; text: string }[];
  theirs: { label: string; awards: string }[];
};

type NewAward = { key: number; itemId: string; playerId: string; code: string; mark: string; times: string };

const LEG_STATE_TEXT: Record<GameState, string> = { done: "", open: "", waiting: "前兩場 1:1 時才加賽", skipped: "不用加賽" };

/** 前兩場不是 1:1 時，加賽的選擇自動清掉。 */
function normalize(winners: (string | null)[]): (string | null)[] {
  const states = gameStates(winners.length, winners);
  return winners.map((w, i) => (states[i] === "waiting" || states[i] === "skipped" ? null : w));
}

const same = (a: (string | null)[], b: (string | null)[]) => a.length === b.length && a.every((w, i) => w === b[i]);
const awardText = (a: Pick<NewAward, "code" | "mark" | "times">) => `${a.code}${a.mark ? ` ${a.mark}` : ""}${Number(a.times) > 1 ? ` ×${a.times}` : ""}`;

function SaveButton({ dirty }: { dirty: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="primary" disabled={pending || !dirty}>
      <Icon name="check" size={16} /> {pending ? "儲存中…" : "儲存"}
    </button>
  );
}

/** 一位隊員的 Award 輸入：MARK 要填 5～9 的數值；OFF 以外的項目要填次數。按「加入」只加到畫面上。 */
function AwardAdder({ types, playerName, onAdd }: { types: AwardType[]; playerName: string; onAdd: (a: { code: string; mark: string; times: string }) => string | null }) {
  const [code, setCode] = useState("");
  const [mark, setMark] = useState("");
  const [times, setTimes] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const type = types.find((t) => t.code === code);
  const add = () => {
    const problem = onAdd({ code, mark: type?.needs_value ? mark : "", times: type?.has_count ? times : "1" });
    setError(problem);
    if (!problem) { setCode(""); setMark(""); setTimes("1"); }
  };
  return (
    <>
      <div className="award-form">
        <select value={code} onChange={(e) => { setCode(e.target.value); setError(null); }} aria-label={`${playerName} 的 Award`}>
          <option value="" disabled>選擇 Award</option>
          {types.map((t) => <option key={t.code} value={t.code}>{t.code}</option>)}
        </select>
        {type?.needs_value && (
          <label><span>數值</span>
            <input type="number" min={5} max={9} step={1} inputMode="numeric" placeholder="5～9" value={mark} onChange={(e) => setMark(e.target.value)} aria-label={`${code} 數值（5～9）`} />
          </label>
        )}
        {type?.has_count && (
          <label><span>次數</span>
            <input type="number" min={1} max={10} step={1} inputMode="numeric" value={times} onChange={(e) => setTimes(e.target.value)} aria-label={`${code} 次數（1～10）`} />
          </label>
        )}
        <button type="button" className="sm" onClick={add}><Icon name="plus" size={14} /> 加入</button>
      </div>
      {error && <div className="field-error">{error}</div>}
    </>
  );
}

export function MatchForm({
  action,
  home,
  away,
  scorer,
  games,
  types,
  footer,
}: {
  action: (formData: FormData) => Promise<void>;
  home: Team;
  away: Team;
  /** 本隊是否負責登記勝敗。 */
  scorer: boolean;
  games: GameView[];
  types: AwardType[];
  /** 已儲存、沒有未儲存變更時顯示（送出戰績）。 */
  footer: ReactNode;
}) {
  const initial = useMemo(() => Object.fromEntries(games.map((g) => [g.item_id, normalize(g.winners)])), [games]);
  const [winners, setWinners] = useState<Record<string, (string | null)[]>>(initial);
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState<NewAward[]>([]);
  const [nextKey, setNextKey] = useState(1);

  const changedItems = games.filter((g) => !same(winners[g.item_id], initial[g.item_id]));
  const dirty = changedItems.length > 0 || removed.length > 0 || added.length > 0;

  // 有未儲存的變更時，離開頁面前提醒。
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const teamName = (id: string | null) => (id === home.id ? home.name : id === away.id ? away.name : "—");
  const pick = (itemId: string, index: number, teamId: string) => {
    const next = [...winners[itemId]];
    next[index] = next[index] === teamId ? null : teamId; // 再按一次取消
    setWinners({ ...winners, [itemId]: normalize(next) });
  };
  const addAward = (itemId: string, playerId: string) => (a: { code: string; mark: string; times: string }) => {
    const type = types.find((t) => t.code === a.code);
    if (!type) return "請選擇 Award 項目";
    if (type.needs_value && !/^[5-9]$/.test(a.mark)) return `${a.code} 請輸入 5、6、7、8 或 9`;
    if (type.has_count && !/^([1-9]|10)$/.test(a.times)) return `${a.code} 的次數請輸入 1～10`;
    setAdded([...added, { key: nextKey, itemId, playerId, ...a }]);
    setNextKey(nextKey + 1);
    return null;
  };

  const entries = JSON.stringify({
    winners: scorer ? changedItems.map((g) => ({ itemId: g.item_id, games: winners[g.item_id] })) : [],
    addAwards: added.map(({ itemId, playerId, code, mark, times }) => ({ itemId, playerId, code, mark, times })),
    removeAwards: removed,
  });

  return (
    <>
      <form action={action} id="match-form">
        <input type="hidden" name="entries" value={entries} />
        {games.map((game, index) => {
          const w = winners[game.item_id];
          const states = gameStates(w.length, w);
          const multi = game.legs.length > 1;
          const winner = itemWinner(w.length, w);
          const count = (id: string) => states.filter((s, i) => s === "done" && w[i] === id).length;
          const score = multi ? `${count(home.id)}：${count(away.id)}` : "";
          const buttons = (i: number) => (
            <div className="winner">
              {[home, away].map((t) => (
                <button key={t.id} type="button" className={w[i] === t.id ? "success" : undefined} aria-pressed={w[i] === t.id} onClick={() => pick(game.item_id, i, t.id)}>
                  {w[i] === t.id && <Icon name="check" size={15} />} {t.name} 勝
                </button>
              ))}
            </div>
          );
          const theirs = game.theirs;
          return (
            <div key={game.item_id} className="public-card" id={`game-${game.item_id}`}>
              <div className="row between">
                <h2>{index + 1}. {game.name}</h2>
                {winner ? <span className="badge yes">勝：{teamName(winner)}{score && `（${score}）`}</span>
                  : <span className="badge pending">{score && score !== "0：0" ? `進行中 ${score}` : "未登記"}</span>}
              </div>
              <div className="muted" style={{ margin: "6px 0 12px" }}>
                {home.name}：{game.home_players}<br />
                {away.name}：{game.away_players}
              </div>
              {multi ? (
                <div className="legs">
                  {game.legs.map((leg, i) => (
                    <div key={leg.game_no} className={`leg leg-${states[i]}`}>
                      <div className="row between">
                        <b>{leg.label}：{leg.name}</b>
                        {w[i] ? <span className="badge yes">勝：{teamName(w[i])}</span>
                          : LEG_STATE_TEXT[states[i]] ? <span className="faint">{LEG_STATE_TEXT[states[i]]}</span> : <span className="badge pending">未登記</span>}
                      </div>
                      {leg.players && states[i] !== "skipped" && <div className="faint">{leg.players}</div>}
                      {scorer && (states[i] === "open" || states[i] === "done") && buttons(i)}
                    </div>
                  ))}
                </div>
              ) : scorer && buttons(0)}

              <div className="group-label">本隊 Award</div>
              {game.my_players.length === 0 ? <div className="faint">本隊這一局沒有排人</div> : (
                <div className="stack" style={{ gap: 12 }}>
                  {game.my_players.map((player) => (
                    <div key={player.id} className="award-player">
                      <div className="row">
                        <b>{player.label}</b>
                        {game.my_awards.filter((a) => a.player_id === player.id).map((a) => {
                          const off = removed.includes(a.id);
                          return (
                            <button key={a.id} type="button" className={`award-tag${off ? " removed" : ""}`}
                              onClick={() => setRemoved(off ? removed.filter((id) => id !== a.id) : [...removed, a.id])}
                              aria-label={off ? `復原 ${player.label} 的 ${a.text}` : `移除 ${player.label} 的 ${a.text}`}>
                              {a.text} <Icon name={off ? "plus" : "x"} size={12} />
                            </button>
                          );
                        })}
                        {added.filter((a) => a.itemId === game.item_id && a.playerId === player.id).map((a) => (
                          <button key={a.key} type="button" className="award-tag pending" onClick={() => setAdded(added.filter((x) => x.key !== a.key))}
                            aria-label={`取消 ${player.label} 的 ${awardText(a)}`} title="尚未儲存">
                            {awardText(a)} <Icon name="x" size={12} />
                          </button>
                        ))}
                      </div>
                      <AwardAdder types={types} playerName={player.label} onAdd={addAward(game.item_id, player.id)} />
                    </div>
                  ))}
                </div>
              )}
              {theirs.length > 0 && (
                <>
                  <div className="group-label">對方 Award</div>
                  {theirs.map((a) => <div key={a.label} className="muted">{a.label}：{a.awards}</div>)}
                </>
              )}
            </div>
          );
        })}
        <div className={`save-bar${dirty ? " dirty" : ""}`}>
          <span>{dirty ? "有尚未儲存的變更" : "所有登記都已儲存"}</span>
          <SaveButton dirty={dirty} />
        </div>
      </form>
      {dirty ? (
        <div className="public-card">
          <h2 style={{ marginBottom: 8 }}>送出戰績</h2>
          <div className="muted">有尚未儲存的變更，請先按「儲存」。</div>
        </div>
      ) : footer}
    </>
  );
}
