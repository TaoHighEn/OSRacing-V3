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

/** 每隊對抗一次（圓桌輪轉法），每場抽籤決定主隊。隊數為奇數時每輪有一隊輪空。 */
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

const SEARCH_MS = 1200;
const SKIP_CHANCE = [0, 5, 15, 30]; // 偶爾讓某隊這輪休息（%），避免卡在排不下去的組合

function doubleAttempt(n: number, skip: number, rng: Rng): [number, number][][] | null {
  const left = new Set<number>();
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) left.add(i * n + j);
  const homeLeft = Array<number>(n).fill(n - 1);
  const awayLeft = Array<number>(n).fill(n - 1);
  const lastHome = Array<boolean>(n).fill(false);
  const canHome = (i: number) => !lastHome[i] && homeLeft[i] - 1 <= awayLeft[i];
  const canAway = (j: number) => homeLeft[j] <= awayLeft[j];
  const rounds: [number, number][][] = [];
  let idle = 0;

  while (left.size > 0) {
    let best: [number, number][] = [];
    for (let t = 0; t < 6; t++) {
      const used = new Set<number>();
      const round: [number, number][] = [];
      // 剩餘場數多的隊伍先排，同場數隨機。
      const order = shuffle([...Array(n).keys()], rng).sort((a, b) => homeLeft[b] + awayLeft[b] - homeLeft[a] - awayLeft[a]);
      for (const i of order) {
        if (used.has(i) || (skip > 0 && rng(100) < skip)) continue;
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
  const until = Date.now() + SEARCH_MS;
  let best: [number, number][][] | null = null;
  for (let k = 0; Date.now() < until && best?.length !== floor; k++) {
    const rounds = doubleAttempt(n, SKIP_CHANCE[k % SKIP_CHANCE.length], rng);
    if (rounds && (!best || rounds.length < best.length)) best = rounds;
  }
  return (best ?? eulerRounds(n, rng)).map((round) => round.map(([h, a]) => [names[h], names[a]] as Pairing));
}

// ---- 對外 -------------------------------------------------------------------

type Scheduler = { label: string; description: string; generate: (teams: string[], rng: Rng) => Rounds };

export const SCHEDULERS: Record<LeagueFormat, Scheduler> = {
  single: { label: "單循環", description: "每隊對抗一次，抽籤決定主隊", generate: singleRoundRobin },
  double: { label: "雙循環", description: "每隊對抗兩次、主客互換；擔任主隊後，下一場一定是客隊", generate: doubleRoundRobin },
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
