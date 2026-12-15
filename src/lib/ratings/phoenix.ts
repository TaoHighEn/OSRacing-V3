// 鳳凰國際站（play.phoenixdarts.com）玩家查詢。
// 網站的玩家搜尋頁用的 JSON 端點，以真實姓名搜尋（部分比對），只取台灣、姓名完全相同的玩家。
// 一頁最多 20 筆（要求更多會回空結果），所以分頁抓。

import { normalizeName, type Candidate } from "./resolve";

const ENDPOINT = "https://play.phoenixdarts.com/selectPlayerListJson.do";
const PAGE_SIZE = 20;
const MAX_PAGES = 5;
const TIMEOUT_MS = 15_000;
export const USER_AGENT = "Mozilla/5.0 (compatible; dart-league-rating/1.0)";

type PhoenixPlayer = {
  plyrId: number;
  realname: string;
  nationcode: string;
  genRtg: string;
  mlPpd: string;
  mlMpr: string;
};

function num(value: string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toCandidate(p: PhoenixPlayer): Candidate {
  const rating = num(p.genRtg);
  return {
    source: "phoenix",
    id: String(p.plyrId),
    name: p.realname,
    rating: rating != null && rating > 0 ? rating : null,
    ppd: num(p.mlPpd),
    mpr: num(p.mlMpr),
  };
}

async function fetchPage(name: string, page: number): Promise<{ players: PhoenixPlayer[]; total: number }> {
  const params = new URLSearchParams({
    searchNation: "TW",
    searchArea1: "",
    searchType: "1", // 玩家名字
    searchKey: name,
    ratingRange: "0",
    sortType1: "cpttn_rtg",
    sortType2: "desc",
    curPage: String(page),
    fetchSize: String(PAGE_SIZE),
  });
  const res = await fetch(`${ENDPOINT}?${params}`, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`鳳凰國際站回應 ${res.status}`);
  const data = (await res.json()) as { playerList?: PhoenixPlayer[]; playerTotCnt?: number }[];
  const first = Array.isArray(data) ? data[0] : undefined;
  if (!first) throw new Error("鳳凰國際站回應格式不符");
  return { players: first.playerList ?? [], total: Number(first.playerTotCnt ?? 0) };
}

/** 真實姓名完全相同的台灣玩家。連線失敗會丟出例外。 */
export async function searchPhoenix(name: string): Promise<Candidate[]> {
  const target = normalizeName(name);
  if (!target) return [];
  const result: Candidate[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { players, total } = await fetchPage(name.trim(), page);
    for (const p of players) {
      if (p.nationcode === "TW" && normalizeName(p.realname ?? "") === target) result.push(toCandidate(p));
    }
    if (players.length < PAGE_SIZE || page * PAGE_SIZE >= total) break;
  }
  return result;
}
