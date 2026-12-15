import { describe, expect, it } from "vitest";
import { eulerRounds, generateRounds, hasBackToBackBye, matchDates, type Rounds } from "./schedule";

const teams = (n: number) => Array.from({ length: n }, (_, i) => `T${i}`);
const pairKey = (a: string, b: string) => [a, b].sort().join("-");

/** 每隊每輪最多一場。 */
function expectNoClash(rounds: Rounds) {
  for (const round of rounds) {
    const playing = round.flat();
    expect(new Set(playing).size).toBe(playing.length);
    expect(round.length).toBeGreaterThan(0);
  }
}

/** 擔任主隊後，下一場一定是客隊。 */
function expectNoBackToBackHome(rounds: Rounds) {
  const lastHome = new Set<string>();
  for (const [home, away] of rounds.flat()) {
    expect(lastHome.has(home)).toBe(false);
    lastHome.add(home);
    lastHome.delete(away);
  }
}

describe("單循環", () => {
  it.each([2, 3, 4, 5, 8, 11])("%i 隊：每兩隊剛好對抗一次", (n) => {
    const rounds = generateRounds("single", teams(n));
    expectNoClash(rounds);
    const pairs = rounds.flat().map(([h, a]) => pairKey(h, a));
    expect(pairs).toHaveLength((n * (n - 1)) / 2);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect(rounds).toHaveLength(n % 2 ? n : n - 1);
    expect(hasBackToBackBye(teams(n), rounds)).toBe(false);
  });
});

describe("雙循環", () => {
  it.each([2, 3, 4, 5, 6, 8])("%i 隊：主客各一次，擔任主隊後下一場必為客隊", (n) => {
    const rounds = generateRounds("double", teams(n));
    expectNoClash(rounds);
    expectNoBackToBackHome(rounds);
    const matches = rounds.flat().map(([h, a]) => `${h}>${a}`);
    expect(matches).toHaveLength(n * (n - 1));
    expect(new Set(matches).size).toBe(matches.length);
  }, 20_000);

  it.each([3, 5, 7, 9, 11, 13, 21])("%i 隊（奇數）：每週一隊輪空、每隊輪空兩次，輪空的隊伍下週一定出賽；共 2n 週", (n) => {
    for (let k = 0; k < 20; k++) {
      const rounds = generateRounds("double", teams(n));
      expectNoClash(rounds);
      expectNoBackToBackHome(rounds);
      expect(new Set(rounds.flat().map(([h, a]) => `${h}>${a}`)).size).toBe(n * (n - 1));
      expect(rounds).toHaveLength(2 * n);
      expect(rounds.every((r) => r.length === (n - 1) / 2)).toBe(true);
      expect(hasBackToBackBye(teams(n), rounds)).toBe(false);
    }
  });

  it("判斷連續兩週輪空", () => {
    expect(hasBackToBackBye(["A", "B", "C"], [[["A", "B"]], [["A", "C"]], [["C", "B"]]])).toBe(false);
    expect(hasBackToBackBye(["A", "B", "C"], [[["A", "B"]], [["B", "A"]], [["C", "B"]]])).toBe(true);
  });

  it("後備排法（歐拉迴路）同樣符合規則", () => {
    for (const n of [2, 3, 4, 7, 12]) {
      const rounds = eulerRounds(n, (max) => Math.floor(Math.random() * max)).map((r) => r.map(([h, a]) => [`T${h}`, `T${a}`] as [string, string]));
      expectNoClash(rounds);
      expectNoBackToBackHome(rounds);
      expect(new Set(rounds.flat().map(([h, a]) => `${h}>${a}`)).size).toBe(n * (n - 1));
    }
  });
});

describe("賽程日期", () => {
  it("依每週比賽日排定，休賽日順延", () => {
    // 2026-11-06 是週五
    expect(matchDates([5], "2026-11-06", 3, ["2026-11-13"])).toEqual(["2026-11-06", "2026-11-20", "2026-11-27"]);
    expect(matchDates([1, 5], "2026-11-07", 2)).toEqual(["2026-11-09", "2026-11-13"]);
  });
  it("至少要有 2 隊", () => {
    expect(() => generateRounds("single", ["A"])).toThrow("2 隊");
  });
});
