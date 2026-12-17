import { describe, expect, it } from "vitest";
import { computeGame, DEFAULT_SETTINGS, describeHandicap, parseRating, ppdPointsFor, standardValue, stepsBetween, tierOf, type RatingLevel } from "./calc";

// 與 schema 的等級表相同的幾級
const levels: RatingLevel[] = [
  { level: 30, ppd_min: 48, ppd_max: null, mpr_min: 6, mpr_max: null },
  { level: 16, ppd_min: 28.65, ppd_max: 29.99, mpr_min: 3.11, mpr_max: 3.25 },
  { level: 15, ppd_min: 27.3, ppd_max: 28.64, mpr_min: 2.96, mpr_max: 3.1 },
  { level: 12, ppd_min: 23.35, ppd_max: 24.64, mpr_min: 2.51, mpr_max: 2.65 },
  { level: 1, ppd_min: 0, ppd_max: 10.64, mpr_min: 0, mpr_max: 1.09 },
];
const p01 = { handicapType: "ppd" as const, scoring: "countdown" as const, baseScore: 501, minScore: 251 };
const countUp = { handicapType: "ppd" as const, scoring: "countup" as const, baseScore: 0, maxPoints: 251 };
const cricket = { handicapType: "mpr" as const, scoring: "marks" as const, baseScore: 0 };

describe("等級 → 標準 PPD／MPR", () => {
  it("取出等級數字", () => {
    expect(parseRating("16.64")).toBe(16.64);
    expect(parseRating("Rt.8")).toBe(8);
    expect(parseRating("BB")).toBeNull();
    expect(parseRating("")).toBeNull();
  });

  it("xx.0～xx.3 低標、xx.4～xx.6 均標、xx.7～xx.9 高標", () => {
    expect([16.0, 16.39, 16.4, 16.69, 16.7, 16.99].map(tierOf)).toEqual(["low", "low", "mid", "mid", "high", "high"]);
  });

  it("低標取下限、均標取中間、高標取上限；Lv.30 沒有上限用下限", () => {
    expect(standardValue(16.2, "ppd", levels)).toEqual({ level: 16, tier: "low", value: 28.65 });
    expect(standardValue(16.64, "ppd", levels)).toEqual({ level: 16, tier: "mid", value: 29.32 });
    expect(standardValue(16.9, "mpr", levels)).toEqual({ level: 16, tier: "high", value: 3.25 });
    expect(standardValue(30.8, "ppd", levels)).toMatchObject({ level: 30, value: 48 });
    expect(standardValue(0.5, "ppd", levels)).toMatchObject({ level: 1, tier: "mid" });
  });

  it("級距用整數計算，不受浮點誤差影響", () => {
    expect(stepsBetween(29.32 - 28.65, 0.01)).toBe(67);
    expect(stepsBetween(0.12, 0.04)).toBe(3);
    expect(stepsBetween(0.119, 0.04)).toBe(2);
    expect(stepsBetween(-1, 0.04)).toBe(0);
  });
});

describe("一局的讓分", () => {
  it("PPD 每差 0.01 讓 1.7 分，合計後不足 1 分無條件捨去", () => {
    expect([ppdPointsFor(67, 1.7), ppdPointsFor(10, 1.7), ppdPointsFor(3, 1.7), ppdPointsFor(0, 1.7)]).toEqual([113, 17, 5, 0]);
  });

  it("PPD 扣分賽：最高者不讓，其他人從起始分數扣", () => {
    // 29.32 vs 28.65：差 0.67 → 67 × 1.7 = 113.9 → 113
    const r = computeGame(p01, [{ key: "a", rating: 16.64 }, { key: "b", rating: 16.2 }], levels, DEFAULT_SETTINGS);
    expect(r.map((h) => [h.key, h.steps, h.points, h.startScore])).toEqual([["a", 0, 0, 501], ["b", 67, 113, 388]]);
  });

  it("扣分賽最低讓到 501 → 251、701 → 451、1101 → 801", () => {
    // 29.99 vs 23.35：差 6.64 → 664 × 1.7 = 1128 分，三種都扣到最低
    const players = [{ key: "a", rating: 16.9 }, { key: "b", rating: 12.0 }];
    const start = (baseScore: number, minScore: number) =>
      computeGame({ ...p01, baseScore, minScore }, players, levels, DEFAULT_SETTINGS)[1];
    expect(start(501, 251)).toMatchObject({ startScore: 251, points: 250 });
    expect(start(701, 451)).toMatchObject({ startScore: 451, points: 250 });
    expect(start(1101, 801)).toMatchObject({ startScore: 801, points: 300 });
    // 沒到最低就照算：差 1.34 → 134 × 1.7 = 227.8 → 227
    expect(computeGame({ ...p01, baseScore: 1101, minScore: 801 }, [{ key: "a", rating: 16.9 }, { key: "b", rating: 16.2 }], levels, DEFAULT_SETTINGS)[1])
      .toMatchObject({ startScore: 874, points: 227 });
    // 沒設最低：照扣
    expect(computeGame({ ...p01, minScore: null }, players, levels, DEFAULT_SETTINGS)[1]).toMatchObject({ startScore: 501 - 1128 });
  });

  it("PPD 加分賽（Count Up）：讓分加到起始分數，最多讓 251 分", () => {
    const r = computeGame(countUp, [{ key: "a", rating: 16.64 }, { key: "b", rating: 16.2 }], levels, DEFAULT_SETTINGS);
    expect(r.find((h) => h.key === "b")).toMatchObject({ points: 113, startScore: 113 });
    // 讓分上限 251：差 6.64 → 1128 分 → 251
    const far = computeGame(countUp, [{ key: "a", rating: 16.9 }, { key: "b", rating: 12.0 }], levels, DEFAULT_SETTINGS);
    expect(far[1]).toMatchObject({ points: 251, startScore: 251 });
  });

  it("多人賽：以全場最高者為準，隊友也受讓", () => {
    const r = computeGame(p01, [{ key: "a1", rating: 16.9 }, { key: "a2", rating: 16.2 }, { key: "b1", rating: 16.64 }], levels, DEFAULT_SETTINGS);
    // 標準 PPD：29.99、28.65、29.32 → 差 0、1.34、0.67 → 讓 0、227、113
    expect(r.map((h) => h.startScore)).toEqual([501, 274, 388]);
  });

  it("MPR：每差 0.04 讓 1 Mark，最多 8 Mark，第 9 個 Mark 起每 Mark 加 15 分", () => {
    const s = DEFAULT_SETTINGS;
    // 3.25 vs 2.96：差 0.29 → 7 Mark
    expect(computeGame(cricket, [{ key: "a", rating: 16.9 }, { key: "b", rating: 15.1 }], levels, s)[1]).toMatchObject({ marks: 7, points: 0 });
    // 3.25 vs 2.93（Lv.15 中間 3.03）：差 0.22 → 5 Mark
    expect(computeGame(cricket, [{ key: "a", rating: 16.9 }, { key: "b", rating: 15.5 }], levels, s)[1]).toMatchObject({ marks: 5, points: 0 });
    // 3.25 vs 2.51：差 0.74 → 18 Mark → 8 Mark + 10 × 15 分
    expect(computeGame(cricket, [{ key: "a", rating: 16.9 }, { key: "b", rating: 12.0 }], levels, s)[1]).toMatchObject({ marks: 8, points: 150, startScore: 150 });
    // 差 0.14：每 0.017 → 8 Mark 不加分；每 0.015 → 9 Mark → 8 Mark + 15 分
    expect(computeGame(cricket, [{ key: "a", rating: 16.9 }, { key: "b", rating: 16.0 }], levels, { ...s, mprStep: 0.017 })[1]).toMatchObject({ marks: 8, points: 0 });
    expect(computeGame(cricket, [{ key: "a", rating: 16.9 }, { key: "b", rating: 16.0 }], levels, { ...s, mprStep: 0.015 })[1]).toMatchObject({ marks: 8, points: 15 });
  });

  it("MPR 加分賽（Cricket Count Up）：不讓 Mark，每個 Mark 換成 15 分，最多 251 分", () => {
    const ccu = { handicapType: "mpr" as const, scoring: "countup" as const, baseScore: 0, maxPoints: 251 };
    // 3.25 vs 2.96：差 0.29 → 7 Mark → 105 分
    expect(computeGame(ccu, [{ key: "a", rating: 16.9 }, { key: "b", rating: 15.1 }], levels, DEFAULT_SETTINGS)[1]).toMatchObject({ marks: 0, points: 105, startScore: 105 });
    // 3.25 vs 2.51：差 0.74 → 18 Mark → 270 分 → 上限 251
    expect(computeGame(ccu, [{ key: "a", rating: 16.9 }, { key: "b", rating: 12.0 }], levels, DEFAULT_SETTINGS)[1]).toMatchObject({ marks: 0, points: 251, startScore: 251 });
  });

  it("團體賽：兩隊各自加總標準值，合計低的一隊依差距受讓，同隊共用起始分數", () => {
    const team = { ...p01, teamGame: true };
    // A 隊 29.99 + 28.65 = 58.64、B 隊 29.32 + 28.65 = 57.97 → 差 0.67 → 67 × 1.7 = 113 分
    const r = computeGame(
      team,
      [{ key: "a1", rating: 16.9, team: "A" }, { key: "a2", rating: 16.2, team: "A" }, { key: "b1", rating: 16.64, team: "B" }, { key: "b2", rating: 16.2, team: "B" }],
      levels,
      DEFAULT_SETTINGS,
    );
    expect(r.map((h) => h.startScore)).toEqual([501, 501, 388, 388]);
    // 個人賽同一組人：各自與全場最高者比
    const solo = computeGame(p01, [{ key: "a1", rating: 16.9 }, { key: "a2", rating: 16.2 }, { key: "b1", rating: 16.64 }, { key: "b2", rating: 16.2 }], levels, DEFAULT_SETTINGS);
    expect(solo.map((h) => h.startScore)).toEqual([501, 274, 388, 274]);
    // Cricket 團體賽：3.25 + 2.51 = 5.76 vs 2.96 + 2.51 = 5.47 → 差 0.29 → 7 Mark
    const c = computeGame({ ...cricket, teamGame: true },
      [{ key: "a1", rating: 16.9, team: "A" }, { key: "a2", rating: 12.0, team: "A" }, { key: "b1", rating: 15.1, team: "B" }, { key: "b2", rating: 12.0, team: "B" }],
      levels, DEFAULT_SETTINGS);
    expect(c.map((h) => h.marks)).toEqual([0, 0, 7, 7]);
    // 只有一隊上場：沒有對手
    expect(computeGame(team, [{ key: "a1", rating: 16.9, team: "A" }, { key: "a2", rating: 16.2, team: "A" }], levels, DEFAULT_SETTINGS)[0].note).toBe("沒有對手");
  });

  it("有人沒有等級：整局無法計算", () => {
    const r = computeGame(p01, [{ key: "a", rating: 16.64 }, { key: "b", rating: null }], levels, DEFAULT_SETTINGS);
    expect(r.map((h) => [h.steps, h.note])).toEqual([[null, "有選手未填等級，無法計算"], [null, "未填等級"]]);
  });
});

describe("顯示文字", () => {
  const base = { handicap_type: "ppd" as const, scoring: "countdown" as const, marks: 0, note: "" };
  it("PPD", () => {
    expect(describeHandicap({ ...base, start_score: 501, points: 0, steps: 0 })).toBe("501");
    expect(describeHandicap({ ...base, start_score: 300, points: 201, steps: 67 })).toBe("300");
  });
  it("MPR", () => {
    const m = { handicap_type: "mpr" as const, scoring: "marks" as const, start_score: 0, note: "" };
    expect(describeHandicap({ ...m, marks: 0, points: 0, steps: 0 })).toBe("0 Mark");
    expect(describeHandicap({ ...m, marks: 5, points: 0, steps: 5 })).toBe("5 Mark");
    expect(describeHandicap({ ...m, marks: 8, points: 150, steps: 18 })).toBe("8 Mark + 150 分");
    // Cricket Count Up（加分賽）只顯示起始分數
    expect(describeHandicap({ ...m, scoring: "countup", marks: 0, start_score: 105, points: 105, steps: 7 })).toBe("105");
  });
  it("無法計算時顯示原因", () => {
    expect(describeHandicap({ ...base, start_score: null, points: null, steps: null, note: "未填等級" })).toBe("未填等級");
  });
});
