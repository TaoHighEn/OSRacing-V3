// 讓分計算（純函式，不碰資料庫）。
//
// 1. 選手的等級（players.level，例如 16.64）→ 等級表第 16 級的 PPD／MPR 區間：
//      xx.0～xx.3 取區間低標（下限）、xx.4～xx.6 取均標（上下限的中間）、xx.7～xx.9 取高標（上限）。
//    Lv.30 沒有上限，一律用下限。
// 2. 同一局所有上場選手（雙方、多人賽含隊友）中標準值最高的人不讓分，
//    其他人與最高者的差距，每一個級距：
//      PPD：讓 ppdPoints 分（可有小數，合計後不足 1 分無條件捨去）。扣分賽（501、701、1101）從起始分數扣，
//           最低扣到項目的最低起始分數（501 → 251、701 → 451、1101 → 801）；加分賽（Count Up）加到起始分數，
//           最多讓到項目的讓分上限（Count Up → 251 分）。
//      MPR：讓 mprMarks 個 Mark；最多讓 markMax 個 Mark（預設 8），超過的部分（第 9 個起）每 Mark 改為加 markPoints 分。
// 3. 有任何一位上場選手沒有等級時，這一局無法計算（不知道誰最高）。

export type HandicapType = "ppd" | "mpr";
export type Scoring = "countdown" | "countup" | "marks";

export type RatingLevel = { level: number; ppd_min: number; ppd_max: number | null; mpr_min: number; mpr_max: number | null };

export type HandicapSettings = {
  ppdStep: number;
  ppdPoints: number;
  mprStep: number;
  mprMarks: number;
  markMax: number;
  markPoints: number;
};

export const DEFAULT_SETTINGS: HandicapSettings = { ppdStep: 0.01, ppdPoints: 1.7, mprStep: 0.04, mprMarks: 1, markMax: 8, markPoints: 15 };

export type Tier = "low" | "mid" | "high";
export const TIER_LABEL: Record<Tier, string> = { low: "低標", mid: "均標", high: "高標" };

/** 從等級文字取出數字：「16.64」→ 16.64、「Rt.8」→ 8；沒有數字回傳 null。 */
export function parseRating(level: string | null | undefined): number | null {
  const m = /(\d+(?:\.\d+)?)/.exec(level ?? "");
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 等級的第一位小數決定低標／均標／高標。 */
export function tierOf(rating: number): Tier {
  const digit = Math.floor(Math.round(rating * 100) / 10) % 10; // 16.64 → 6
  return digit <= 3 ? "low" : digit <= 6 ? "mid" : "high";
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 依等級表換算的標準 PPD 或 MPR。等級超出 1～30 時取最近的一級。 */
export function standardValue(rating: number, type: HandicapType, levels: RatingLevel[]): { level: number; tier: Tier; value: number } | null {
  if (levels.length === 0) return null;
  const maxLevel = Math.max(...levels.map((l) => l.level));
  const level = Math.min(Math.max(Math.floor(rating), 1), maxLevel);
  const row = levels.find((l) => l.level === level);
  if (!row) return null;
  const min = Number(type === "ppd" ? row.ppd_min : row.mpr_min);
  const maxRaw = type === "ppd" ? row.ppd_max : row.mpr_max;
  const max = maxRaw == null ? min : Number(maxRaw);
  const tier = tierOf(rating);
  const value = tier === "low" ? min : tier === "high" ? max : round2((min + max) / 2);
  return { level, tier, value };
}

/** 差距有幾個級距（無條件捨去）。用千分位整數計算，避免浮點誤差。 */
export function stepsBetween(diff: number, step: number): number {
  const d = Math.round(diff * 1000);
  const s = Math.round(step * 1000);
  if (d <= 0 || s <= 0) return 0;
  return Math.floor(d / s);
}

export type Participant = { key: string; rating: number | null };

export type Handicap = {
  key: string;
  rating: number | null;
  standard: number | null;
  steps: number | null;
  /** 起始分數（Cricket 類為讓的 Mark 換算後要加的分數，從 base 起算）。 */
  startScore: number | null;
  marks: number | null;
  points: number | null;
  note: string;
};

/** minScore：扣分賽讓分後的最低起始分數；maxPoints：PPD 讓分上限。null 表示不限。 */
export type GameRule = { handicapType: HandicapType; scoring: Scoring; baseScore: number; minScore?: number | null; maxPoints?: number | null };

/** 級距數 × 每級距讓分，不足 1 分無條件捨去（用百分位整數計算，避免 67 × 1.7 這類浮點誤差）。 */
export function ppdPointsFor(steps: number, perStep: number): number {
  return Math.floor((steps * Math.round(perStep * 100)) / 100);
}

/** 一局的讓分。participants 是雙方所有上場選手。 */
export function computeGame(rule: GameRule, participants: Participant[], levels: RatingLevel[], s: HandicapSettings): Handicap[] {
  const missing = participants.filter((p) => p.rating == null);
  if (missing.length > 0 || participants.length < 2) {
    return participants.map((p) => ({
      key: p.key, rating: p.rating, standard: null, steps: null, startScore: null, marks: null, points: null,
      note: p.rating == null ? "未填等級" : participants.length < 2 ? "沒有對手" : "有選手未填等級，無法計算",
    }));
  }
  const standards = participants.map((p) => ({ p, std: standardValue(p.rating!, rule.handicapType, levels) }));
  if (standards.some((x) => !x.std)) {
    return participants.map((p) => ({ key: p.key, rating: p.rating, standard: null, steps: null, startScore: null, marks: null, points: null, note: "等級表沒有資料" }));
  }
  const top = Math.max(...standards.map((x) => x.std!.value));

  return standards.map(({ p, std }) => {
    const value = std!.value;
    const tierNote = `Lv.${std!.level} ${TIER_LABEL[std!.tier]} ${rule.handicapType.toUpperCase()} ${value.toFixed(2)}`;
    if (rule.handicapType === "ppd") {
      const steps = stepsBetween(top - value, s.ppdStep);
      let points = ppdPointsFor(steps, s.ppdPoints);
      if (rule.scoring !== "countup" && rule.minScore != null && rule.baseScore > rule.minScore) {
        points = Math.min(points, rule.baseScore - rule.minScore); // 最低讓到 minScore
      }
      if (rule.maxPoints != null) points = Math.min(points, rule.maxPoints); // 讓分上限
      const startScore = rule.scoring === "countup" ? rule.baseScore + points : rule.baseScore - points;
      return { key: p.key, rating: p.rating, standard: value, steps, startScore, marks: 0, points, note: tierNote };
    }
    const steps = stepsBetween(top - value, s.mprStep);
    const total = steps * s.mprMarks;
    const marks = Math.min(total, s.markMax); // 超過 markMax 的 Mark 換成分數

    const points = (total - marks) * s.markPoints;
    return { key: p.key, rating: p.rating, standard: value, steps, startScore: rule.baseScore + points, marks, points, note: tierNote };
  });
}

/** 顯示在選手旁的文字（這位選手得到的讓分）。範例：「起始 461（受讓 40）」「受讓 7 Mark + 45 分」「不受讓」。 */
export function describeHandicap(h: { scoring: Scoring; handicap_type: HandicapType; start_score: number | null; marks: number | null; points: number | null; steps: number | null; note: string }): string {
  if (h.steps == null) return h.note || "無法計算";
  if (h.handicap_type === "ppd") return h.points ? `起始 ${h.start_score}（受讓 ${h.points}）` : `起始 ${h.start_score}`;
  if (!h.marks && !h.points) return "不受讓";
  return "受讓 " + [h.marks ? `${h.marks} Mark` : "", h.points ? `${h.points} 分` : ""].filter(Boolean).join(" + ");
}
