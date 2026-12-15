// 玩家等級查詢：判斷規則（純函式，不連網、不碰資料庫）。
//
// 以鳳凰國際站的 General Rating 為準，pdarts 只用來補：
// 1. 鳳凰只有一位同名、而且有 General Rating → 用鳳凰。
// 2. 鳳凰有多位同名：
//    - pdarts 只有一位 → 用 pdarts 的 PPD／MPR 對出鳳凰的同一人，對得到就用那位的 General Rating；
//      對不到就用 pdarts 這位唯一的資料（只有一邊重名時，選單一的那個）。
//    - pdarts 也重名或查不到 → 無法判斷。
// 3. 鳳凰查不到（或那一位沒有 General Rating）：
//    - pdarts 只有一位 → 用 pdarts 的 Rating（Competition Rating，聯賽）。
//    - pdarts 有多位 → 鳳凰正好有一位時用成績對出 pdarts 的同一人，否則無法判斷。
//    - pdarts 也查不到 → 查無資料。
// 查無資料或無法判斷時，由隊長自行填入隊員卡片等級。

export type RatingSource = "phoenix" | "pdarts";

export type Candidate = {
  source: RatingSource;
  /** 該系統的玩家編號：鳳凰為 plyrId，pdarts 為 member_no。 */
  id: string;
  name: string;
  /** 鳳凰為 General Rating，pdarts 為 Competition Rating（聯賽）。沒有資料為 null。 */
  rating: number | null;
  ppd: number | null;
  mpr: number | null;
};

export type Resolution =
  | { status: "found"; source: RatingSource; rating: number; id: string; note: string }
  | { status: "not_found" | "ambiguous"; note: string };

/** pdarts 的成績是定期從鳳凰匯入的，會晚幾天，兩邊數字容許小幅落差。 */
const PPD_TOLERANCE = 1.5;
const MPR_TOLERANCE = 0.3;

export function normalizeName(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, "");
}

function sameStats(a: Candidate, b: Candidate): boolean {
  if (a.ppd == null || b.ppd == null || a.mpr == null || b.mpr == null) return false;
  if (a.ppd <= 0 || b.ppd <= 0) return false;
  return Math.abs(a.ppd - b.ppd) <= PPD_TOLERANCE && Math.abs(a.mpr - b.mpr) <= MPR_TOLERANCE;
}

/** 在 list 中找和 target 成績相符的唯一一位；沒有或不只一位回傳 null。 */
function pairByStats(list: Candidate[], target: Candidate): Candidate | null {
  const matched = list.filter((c) => sameStats(c, target));
  return matched.length === 1 ? matched[0] : null;
}

function found(c: Candidate & { rating: number }, note: string): Resolution {
  return { status: "found", source: c.source, rating: c.rating, id: c.id, note };
}

const hasRating = (c: Candidate | null | undefined): c is Candidate & { rating: number } => c?.rating != null;

/** phoenix、pdarts 都只放「真實姓名完全相同」的玩家。 */
export function resolveRating(phoenix: Candidate[], pdarts: Candidate[]): Resolution {
  const phx = phoenix.length;
  const pd = pdarts.length;

  if (phx === 1 && hasRating(phoenix[0])) return found(phoenix[0], "鳳凰國際站");

  if (phx > 1) {
    if (pd === 1) {
      const same = pairByStats(phoenix, pdarts[0]);
      if (hasRating(same)) return found(same, `鳳凰國際站同名 ${phx} 位，以 pdarts 成績比對出同一人`);
      if (hasRating(pdarts[0])) return found(pdarts[0], `鳳凰國際站同名 ${phx} 位無法判斷，改用 pdarts 唯一的資料`);
    }
    return { status: "ambiguous", note: pd > 1 ? `鳳凰國際站同名 ${phx} 位、pdarts 同名 ${pd} 位` : `鳳凰國際站同名 ${phx} 位` };
  }

  // 鳳凰查不到，或只有一位但沒有 General Rating。
  if (pd === 1 && hasRating(pdarts[0])) return found(pdarts[0], phx === 1 ? "鳳凰國際站沒有 General Rating，改用 pdarts" : "鳳凰國際站查無資料，改用 pdarts");
  if (pd > 1) {
    const same = phx === 1 ? pairByStats(pdarts, phoenix[0]) : null;
    if (hasRating(same)) return found(same, `pdarts 同名 ${pd} 位，以鳳凰國際站成績比對出同一人`);
    return { status: "ambiguous", note: `pdarts 同名 ${pd} 位` };
  }
  return { status: "not_found", note: "鳳凰國際站與 pdarts 都查無資料" };
}

/** 存進 players.level 的文字。 */
export function formatRating(rating: number): string {
  return rating.toFixed(2);
}

export const SOURCE_LABEL: Record<RatingSource, string> = {
  phoenix: "鳳凰 General Rating",
  pdarts: "pdarts 聯賽 Rating",
};
