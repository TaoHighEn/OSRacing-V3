// 一局（聯賽的一個比賽項目）包含的場次。純函式，畫面與資料存取共用。
//
// 一局有 1～3 場，依順序比賽，先拿下過半場數的一方贏得這一局：
//   1 場：贏 1 場；3 場（三戰兩勝）：第 1、2 場是一般場次，1:1 時加賽第 3 場。
// 不允許只有 2 場（會平手），第 2 場有設定時一定要設定加賽。

export const MAX_ITEM_GAMES = 3;

export type ItemGame = { game_no: number; game_type_id: string; name: string; xuefen: boolean };

/** 01 遊戲（501、701、1101）：扣分賽且有起始分數。雪分只適用 01 遊戲，而且限多人賽（上場 2 人以上）。 */
export function isZeroOne(t: { scoring: string; base_score: number }): boolean {
  return t.scoring === "countdown" && t.base_score > 0;
}

/** 範例：「701（雪分）」 */
export function gameLabel(g: { name: string; xuefen: boolean }): string {
  return g.xuefen ? `${g.name}（雪分）` : g.name;
}

/** 第 3 場是 1:1 時的加賽。 */
export function isTiebreak(total: number, gameNo: number): boolean {
  return total === 3 && gameNo === 3;
}

/** 範例：「第 2 場」「加賽」 */
export function gameNoLabel(total: number, gameNo: number): string {
  return isTiebreak(total, gameNo) ? "加賽" : `第 ${gameNo} 場`;
}

/** 沒有自訂名稱時的局名：一般場次的名稱用「＋」連起來，加賽不列入。範例：「701（雪分）＋Cricket」 */
export function itemAutoName(games: { name: string; xuefen: boolean }[]): string {
  const regular = games.length === 3 ? games.slice(0, 2) : games;
  return regular.map(gameLabel).join("＋");
}

/** 贏得一局需要的場數。 */
export function winsNeeded(total: number): number {
  return Math.floor(Math.max(total, 1) / 2) + 1;
}

/**
 * 各場目前的狀態（winners 依場次順序，未登記為 null）：
 *   done 已登記；open 可以登記；waiting 加賽要等前兩場都登記；skipped 前兩場同一隊贏，不用加賽。
 */
export type GameState = "done" | "open" | "waiting" | "skipped";

export function gameStates(total: number, winners: (string | null)[]): GameState[] {
  const n = Math.max(total, 1);
  return Array.from({ length: n }, (_, i): GameState => {
    if (!isTiebreak(n, i + 1)) return winners[i] ? "done" : "open";
    if (!winners[0] || !winners[1]) return "waiting";
    if (winners[0] === winners[1]) return "skipped";
    return winners[i] ? "done" : "open";
  });
}

/** 這一局的勝隊：只計算需要比的場次，先拿到過半場數的一方；還沒分出勝負時為 null。 */
export function itemWinner(total: number, winners: (string | null)[]): string | null {
  const need = winsNeeded(total);
  const states = gameStates(total, winners);
  const wins = new Map<string, number>();
  for (const [i, state] of states.entries()) {
    if (state !== "done") continue;
    const w = winners[i]!;
    wins.set(w, (wins.get(w) ?? 0) + 1);
    if (wins.get(w)! >= need) return w;
  }
  return null;
}
