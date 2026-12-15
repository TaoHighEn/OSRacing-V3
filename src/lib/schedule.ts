import { randomInt } from "node:crypto";
import { addDays, weekdayOf } from "./dates";

// 開賽時的賽程產生器。純運算、不碰資料庫；每種賽制是一個策略（SCHEDULERS），要加新賽制就加一個。

export type LeagueFormat = "single" | "double";

/** 一場對戰，[主隊, 客隊]。 */
export type Pairing = [home: string, away: string];
export type Rounds = Pairing[][];

/** 0 以上、max 未滿的亂數整數。測試時可替換。 */
export type Rng = (max: number) => number;
const secureRng: Rng = (max) => randomInt(max);

function shuffle<T>(list: readonly T[], rng: Rng): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---- 單循環 -----------------------------------------------------------------

/**
 * 每隊對抗一次（圓桌輪轉法），每場抽籤決定主隊。隊數為奇數時每輪有一隊輪空；
 * 每隊整季剛好輪空一次，所以不會連續兩週輪空。
 */
function singleRoundRobin(teams: string[], rng: Rng): Rounds {
  const seats: (string | null)[] = shuffle(teams, rng);
  if (seats.length % 2 === 1) seats.push(null);
  const n = seats.length;
  const rounds: Rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const round: Pairing[] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = seats[i];
      const b = seats[n - 1 - i];
      if (a && b) round.push(rng(2) === 0 ? [a, b] : [b, a]);
    }
    rounds.push(round);
    seats.splice(1, 0, seats.pop()!); // 第一個座位固定，其他輪轉
  }
  return shuffle(rounds, rng);
}

// ---- 雙循環 -----------------------------------------------------------------
// 每兩隊對抗兩次、主客互換，而且每一隊擔任主隊之後，下一場一定是客隊（輪空的週次不算一場）。
// 這個限制下不一定能每週全部隊伍都出賽（例如 4 隊最少要 7 週），所以隨機產生多次，取週數最少的。
// 輪空的隊伍下週一定要出賽（不會連續兩週輪空）：奇數隊一定做到；偶數隊排不到最少週數時盡量做到。

/** 是否有隊伍連續兩週輪空（沒有比賽）。 */
export function hasBackToBackBye(teams: readonly string[], rounds: Rounds): boolean {
  let idle = new Set<string>();
  for (const round of rounds) {
    const playing = new Set(round.flat());
    const now = new Set(teams.filter((t) => !playing.has(t)));
    for (const t of now) if (idle.has(t)) return true;
    idle = now;
  }
  return false;
}

const SEARCH_MS = 1200;
const SKIP_CHANCE = [0, 5, 15, 30]; // 偶爾讓某隊這輪休息（%），避免卡在排不下去的組合

function doubleAttempt(n: number, skip: number, rng: Rng): [number, number][][] | null {
  const left = new Set<number>();
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) left.add(i * n + j);
  const homeLeft = Array<number>(n).fill(n - 1);
  const awayLeft = Array<number>(n).fill(n - 1);
  const lastHome = Array<boolean>(n).fill(false);
  let idleLast = new Set<number>(); // 上週輪空的隊伍，這週優先排
  const canHome = (i: number) => !lastHome[i] && homeLeft[i] - 1 <= awayLeft[i];
  const canAway = (j: number) => homeLeft[j] <= awayLeft[j];
  const rounds: [number, number][][] = [];
  let idle = 0;

  while (left.size > 0) {
    let best: [number, number][] = [];
    for (let t = 0; t < 6; t++) {
      const used = new Set<number>();
      const round: [number, number][] = [];
      // 上週輪空的先排，其次剩餘場數多的隊伍，同場數隨機。
      const order = shuffle([...Array(n).keys()], rng).sort(
        (a, b) => Number(idleLast.has(b)) - Number(idleLast.has(a)) || homeLeft[b] + awayLeft[b] - homeLeft[a] - awayLeft[a],
      );
      for (const i of order) {
        if (used.has(i) || (skip > 0 && !idleLast.has(i) && rng(100) < skip)) continue;
        const options: [number, number][] = [];
        for (const j of order) {
          if (j === i || used.has(j)) continue;
          if (left.has(i * n + j) && canHome(i) && canAway(j)) options.push([i, j]);
          if (left.has(j * n + i) && canHome(j) && canAway(i)) options.push([j, i]);
        }
        if (options.length === 0) continue;
        const pick = options[rng(options.length)];
        used.add(pick[0]).add(pick[1]);
        round.push(pick);
      }
      if (round.length > best.length) best = round;
    }
    if (best.length === 0) {
      if (skip > 0 && idle++ < 5) continue;
      return null;
    }
    const playing = new Set(best.flat());
    idleLast = new Set([...Array(n).keys()].filter((i) => !playing.has(i)));
    for (const [home, away] of best) {
      left.delete(home * n + away);
      homeLeft[home]--;
      awayLeft[away]--;
      lastHome[home] = true;
      lastHome[away] = false;
    }
    rounds.push(best);
  }
  return rounds;
}


/**
 * 2-SAT：每個變數 i 有兩個文字 2i（真）與 2i+1（假）；clauses 是「a 或 b」。
 * 有解時回傳每個變數的值，無解時回傳 null。
 */
function solve2Sat(vars: number, clauses: [number, number][]): boolean[] | null {
  const size = vars * 2;
  const graph: number[][] = Array.from({ length: size }, () => []);
  for (const [a, b] of clauses) {
    graph[a ^ 1].push(b);
    graph[b ^ 1].push(a);
  }
  // Tarjan 強連通元件（非遞迴）；元件編號依完成順序，是反向拓撲序。
  const index = Array<number>(size).fill(-1);
  const low = Array<number>(size).fill(0);
  const comp = Array<number>(size).fill(-1);
  const onStack = Array<boolean>(size).fill(false);
  const stack: number[] = [];
  let counter = 0;
  let comps = 0;
  for (let root = 0; root < size; root++) {
    if (index[root] !== -1) continue;
    const work: [number, number][] = [[root, 0]];
    index[root] = low[root] = counter++;
    stack.push(root);
    onStack[root] = true;
    while (work.length > 0) {
      const frame = work[work.length - 1];
      const [v, edge] = frame;
      if (edge < graph[v].length) {
        frame[1]++;
        const w = graph[v][edge];
        if (index[w] === -1) {
          index[w] = low[w] = counter++;
          stack.push(w);
          onStack[w] = true;
          work.push([w, 0]);
        } else if (onStack[w]) low[v] = Math.min(low[v], index[w]);
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1][0];
        low[parent] = Math.min(low[parent], low[v]);
      }
      if (low[v] === index[v]) {
        for (let w = -1; w !== v;) {
          w = stack.pop()!;
          onStack[w] = false;
          comp[w] = comps;
        }
        comps++;
      }
    }
  }
  const values: boolean[] = [];
  for (let i = 0; i < vars; i++) {
    if (comp[2 * i] === comp[2 * i + 1]) return null;
    values.push(comp[2 * i] < comp[2 * i + 1]);
  }
  return values;
}

/**
 * 奇數隊的雙循環：圓桌法的 n 輪（每輪一隊輪空、每隊剛好輪空一次）前後各用一次，第二次主客互換。
 * 前半季依 offset、offset+s、offset+2s… 的順序比；後半季同樣順序但往後挪一輪（第一輪放到最後），
 * 所以同一隊的兩次輪空不會在相鄰兩週。
 * 每一組對戰在前半季誰當主隊，交給 2-SAT 決定，使每一隊擔任主隊後下一場一定是客隊。
 * 週數為最少的 2n 週；找不到時回傳 null（改用隨機搜尋）。
 */
function oddDoubleRounds(n: number, rng: Rng): [number, number][][] | null {
  const pairsOf = (r: number) => Array.from({ length: (n - 1) / 2 }, (_, k) => [(r + k + 1) % n, (r - k - 1 + n) % n] as [number, number]);
  const pairId = (a: number, b: number) => (a < b ? a * n + b : b * n + a);
  const ids = new Map<number, number>();
  for (let r = 0; r < n; r++) for (const [a, b] of pairsOf(r)) ids.set(pairId(a, b), ids.size);
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const steps = shuffle([...Array(n).keys()].filter((step) => step > 0 && gcd(step, n) === 1), rng);
  for (const step of steps) {
    const offset = rng(n);
    const first = Array.from({ length: n }, (_, j) => (offset + j * step) % n);
    const second = [...first.slice(1), first[0]];
    const order = [...first.map((r) => [r, 0] as const), ...second.map((r) => [r, 1] as const)];
    // 每隊依序的「這場是主隊」文字：變數 v 為真表示編號小的隊伍在前半季當主隊。
    const seq: number[][] = Array.from({ length: n }, () => []);
    for (const [r, part] of order) {
      for (const [a, b] of pairsOf(r)) {
        const v = ids.get(pairId(a, b))!;
        const lowHome = 2 * v + part; // part 0：小編號主隊＝真；part 1：主客互換
        const [lo, hi] = a < b ? [a, b] : [b, a];
        seq[lo].push(lowHome);
        seq[hi].push(lowHome ^ 1);
      }
    }
    const clauses: [number, number][] = [];
    for (const list of seq) for (let k = 0; k + 1 < list.length; k++) clauses.push([list[k] ^ 1, list[k + 1] ^ 1]);
    const values = solve2Sat(ids.size, clauses);
    if (!values) continue;
    return order.map(([r, part]) =>
      pairsOf(r).map(([a, b]) => {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const lowHome = values[ids.get(pairId(a, b))!] !== (part === 1);
        return (lowHome ? [lo, hi] : [hi, lo]) as [number, number];
      }),
    );
  }
  return null;
}

/**
 * 保證有解的後備：走一圈「每個有向對戰恰好一次」的歐拉迴路，每一隊必定先客後主交替出現，
 * 再把每場排到兩隊都有空的最早一週。週數較多，只在隨機搜尋完全失敗時使用。
 */
export function eulerRounds(n: number, rng: Rng): [number, number][][] {
  const next = Array.from({ length: n }, (_, i) => shuffle([...Array(n).keys()].filter((j) => j !== i), rng));
  const stack = [0];
  const path: number[] = [];
  while (stack.length > 0) {
    const v = stack[stack.length - 1];
    const to = next[v].pop();
    if (to === undefined) path.push(stack.pop()!);
    else stack.push(to);
  }
  path.reverse();
  const free = Array<number>(n).fill(0);
  const rounds: [number, number][][] = [];
  for (let k = 0; k + 1 < path.length; k++) {
    const [home, away] = [path[k], path[k + 1]];
    const at = Math.max(free[home], free[away]);
    (rounds[at] ??= []).push([home, away]);
    free[home] = free[away] = at + 1;
  }
  return rounds;
}

function doubleRoundRobin(teams: string[], rng: Rng): Rounds {
  const names = shuffle(teams, rng);
  const n = names.length;
  // 週數下限：奇數隊每週有一隊輪空；偶數隊（2 隊除外）無法每週全部出賽，至少多一週。
  const floor = n === 2 ? 2 : n % 2 === 1 ? 2 * n : 2 * (n - 1) + 1;
  const indexes = [...Array(n).keys()].map(String);
  const valid = (rounds: [number, number][][]) => !hasBackToBackBye(indexes, rounds.map((r) => r.map(([h, a]) => [String(h), String(a)] as Pairing)));
  // 奇數隊直接用構造法（最少週數、不連續輪空）。
  const odd = n % 2 === 1 ? oddDoubleRounds(n, rng) : null;
  if (odd) return odd.map((round) => round.map(([h, a]) => [names[h], names[a]] as Pairing));
  // 偶數隊隨機搜尋：沒有隊伍連續兩週休息的優先，其次週數少；找到最少週數且符合就停。
  // （偶數隊排到最少週數時，每隊剛好休息一週。）
  const better = (a: [number, number][][], b: [number, number][][] | null) =>
    !b || Number(valid(b)) - Number(valid(a)) < 0 || (valid(a) === valid(b) && a.length < b.length);
  const until = Date.now() + SEARCH_MS;
  let best: [number, number][][] | null = null;
  for (let k = 0; Date.now() < until && !(best && best.length === floor && valid(best)); k++) {
    const rounds = doubleAttempt(n, SKIP_CHANCE[k % SKIP_CHANCE.length], rng);
    if (rounds && better(rounds, best)) best = rounds;
  }
  for (let k = 0; k < 50 && !(best && valid(best)); k++) {
    const rounds = eulerRounds(n, rng);
    if (better(rounds, best)) best = rounds;
  }
  return best!.map((round) => round.map(([h, a]) => [names[h], names[a]] as Pairing));
}

// ---- 對外 -------------------------------------------------------------------

type Scheduler = { label: string; description: string; generate: (teams: string[], rng: Rng) => Rounds };

export const SCHEDULERS: Record<LeagueFormat, Scheduler> = {
  single: { label: "單循環", description: "每隊對抗一次，抽籤決定主隊；奇數隊時每週一隊輪空，每隊只輪空一次", generate: singleRoundRobin },
  double: { label: "雙循環", description: "每隊對抗兩次、主客互換；擔任主隊後，下一場一定是客隊；奇數隊時每週一隊輪空，輪空的隊伍下週一定出賽", generate: doubleRoundRobin },
};

export function isLeagueFormat(value: string): value is LeagueFormat {
  return Object.hasOwn(SCHEDULERS, value);
}

export function generateRounds(format: LeagueFormat, teams: string[], rng: Rng = secureRng): Rounds {
  if (teams.length < 2) throw new Error("至少要有 2 隊才能開賽");
  return SCHEDULERS[format].generate(teams, rng);
}

/** 從 from（含）起，依每週比賽日取出 count 個日期，跳過休賽日。 */
export function matchDates(weekdays: number[], from: string, count: number, skip: string[] = []): string[] {
  if (weekdays.length === 0) throw new Error("聯賽沒有設定比賽日");
  const dates: string[] = [];
  for (let date = from; dates.length < count; date = addDays(date, 1)) {
    if (weekdays.includes(weekdayOf(date)) && !skip.includes(date)) dates.push(date);
  }
  return dates;
}
