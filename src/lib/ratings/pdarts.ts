// pdarts.com.tw（台灣鳳凰飛鏢平台）玩家查詢，只用來補鳳凰國際站查不到或無法判斷的玩家。
// 網站的資料放在 Supabase，查詢方式和網站本身相同：
//   search_players(p_q)             用姓名／暱稱搜尋（只搜得到排行榜上的選手），回傳 member_no、real_name
//   get_official_ranking(p_sort)    排行榜，每位選手有 rating、ppd、mpr（Phoenix 官方聯賽等級，定期匯入）
//   public_player_card(p_member_no) 排行榜沒有時，單一選手的公開資料
//
// 連線位址與公開金鑰（anon key）：
//   1. 先用資料庫 settings 的 pdarts_supabase（上次自動取得的）；
//   2. 沒有就用環境變數 PDARTS_SUPABASE_URL、PDARTS_SUPABASE_KEY；
//   3. 都沒有，或查詢失敗（金鑰被換掉、網址改了），就重新打開 pdarts 首頁，從網頁程式取出新的位址與金鑰，
//      存回 settings 後再試一次。仍然失敗時視為 pdarts 暫時無法使用，回傳 null，不影響鳳凰國際站的結果。
// （執行中的網站無法修改 Vercel 環境變數，所以自動取得的值存在資料庫。）

import { getSetting, setSetting } from "../db";
import { USER_AGENT } from "./phoenix";
import { normalizeName, type Candidate } from "./resolve";

const SITE = "https://www.pdarts.com.tw/";
const SETTING_KEY = "pdarts_supabase";
const TIMEOUT_MS = 15_000;

export type PdartsConfig = { url: string; key: string };
type Stats = { rating: number | null; ppd: number | null; mpr: number | null };
type RankingRow = { member_no?: string; real_name?: string; rating?: number | string | null; ppd?: number | string | null; mpr?: number | string | null };

/** 一次背景工作內共用：設定只讀一次、排行榜只抓一次；重新取得金鑰也只做一次。 */
export type PdartsSession = {
  config?: PdartsConfig | null;
  rediscovered?: boolean;
  unavailable?: string;
  ranking?: Map<string, Stats>;
};

// ---- 連線設定 ----------------------------------------------------------------

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/** 金鑰必須是 anon（訪客等級）而且屬於同一個 Supabase 專案。 */
export function validConfig(url: string, key: string): boolean {
  const ref = /^https:\/\/([a-z0-9]+)\.supabase\.co$/.exec(url)?.[1];
  const payload = decodeJwtPayload(key);
  return Boolean(ref && payload && payload.role === "anon" && payload.ref === ref);
}

/** 從網頁程式內容找出 Supabase 位址與 anon key。 */
export function extractConfig(script: string): PdartsConfig | null {
  const urls = [...new Set(script.match(/https:\/\/[a-z0-9]{20}\.supabase\.co/g) ?? [])];
  const keys = [...new Set(script.match(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) ?? [])];
  for (const url of urls) for (const key of keys) if (validConfig(url, key)) return { url, key };
  return null;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`${url} 回應 ${res.status}`);
  return res.text();
}

/** 重新打開 pdarts 首頁，從主程式（/assets/index-*.js）取出位址與金鑰，存進 settings。 */
export async function discoverConfig(): Promise<PdartsConfig> {
  const html = await fetchText(SITE);
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((m) => new URL(m[1], SITE).toString());
  if (scripts.length === 0) throw new Error("pdarts 首頁找不到網頁程式");
  for (const src of scripts) {
    const config = extractConfig(await fetchText(src));
    if (config) {
      await setSetting(SETTING_KEY, JSON.stringify({ ...config, discovered_at: new Date().toISOString() }));
      console.log(`[ratings] 已從 pdarts 網站重新取得連線設定（${config.url}）`);
      return config;
    }
  }
  throw new Error("pdarts 網頁程式中找不到連線設定");
}

async function storedConfig(): Promise<PdartsConfig | null> {
  const saved = await getSetting(SETTING_KEY);
  if (saved) {
    try {
      const { url, key } = JSON.parse(saved) as PdartsConfig;
      if (url && key) return { url, key };
    } catch {
      /* 壞掉的設定當作沒有 */
    }
  }
  const url = process.env.PDARTS_SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.PDARTS_SUPABASE_KEY;
  return url && key ? { url, key } : null;
}

// ---- 查詢 --------------------------------------------------------------------

class PdartsHttpError extends Error {}

async function rpc<T>(config: PdartsConfig, fn: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${config.url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new PdartsHttpError(`pdarts ${fn} 回應 ${res.status}`);
  return (await res.json()) as T;
}

function num(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toStats(row: RankingRow): Stats {
  const rating = num(row.rating);
  return { rating: rating != null && rating > 0 ? rating : null, ppd: num(row.ppd), mpr: num(row.mpr) };
}

async function search(config: PdartsConfig, session: PdartsSession, name: string, target: string): Promise<Candidate[]> {
  const found = await rpc<{ ok?: boolean; players?: { member_no: string; real_name: string | null }[] }>(config, "search_players", { p_q: name });
  if (!found || typeof found !== "object" || !("ok" in found)) throw new PdartsHttpError("pdarts search_players 回應格式不符");
  const players = found.ok ? (found.players ?? []).filter((p) => normalizeName(p.real_name ?? "") === target) : [];
  if (players.length === 0) return [];

  if (!session.ranking) {
    const rows = await rpc<RankingRow[] | { rows?: RankingRow[] }>(config, "get_official_ranking", { p_sort: "rating" });
    session.ranking = new Map();
    for (const row of Array.isArray(rows) ? rows : (rows.rows ?? [])) if (row.member_no) session.ranking.set(row.member_no, toStats(row));
  }
  const result: Candidate[] = [];
  for (const p of players) {
    let stats = session.ranking.get(p.member_no) ?? null;
    if (!stats) {
      const card = await rpc<{ ok?: boolean; player?: RankingRow | null }>(config, "public_player_card", { p_member_no: p.member_no });
      stats = card?.ok && card.player && "rating" in card.player ? toStats(card.player) : null;
    }
    result.push({ source: "pdarts", id: p.member_no, name: p.real_name ?? "", ...(stats ?? { rating: null, ppd: null, mpr: null }) });
  }
  return result;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 真實姓名完全相同的選手。pdarts 暫時無法使用（重新取得金鑰後仍失敗）時回傳 null，
 * 原因記在 session.unavailable，同一次背景工作不再嘗試。
 */
export async function searchPdarts(name: string, session: PdartsSession): Promise<Candidate[] | null> {
  if (process.env.PDARTS === "off" || session.unavailable) return null;
  const target = normalizeName(name);
  if (target.length < 2) return []; // 網站規定至少 2 個字

  if (session.config === undefined) session.config = await storedConfig();
  for (;;) {
    try {
      if (!session.config) throw new PdartsHttpError("尚未取得 pdarts 連線設定");
      return await search(session.config, session, name.trim(), target);
    } catch (err) {
      if (session.rediscovered) {
        session.unavailable = message(err);
        console.error(`[ratings] pdarts 暫時無法使用：${session.unavailable}`);
        return null;
      }
      // 金鑰可能被換掉或網址改了：重新從網站取得一次再試。
      session.rediscovered = true;
      session.ranking = undefined;
      try {
        const fresh = await discoverConfig();
        console.warn(`[ratings] pdarts 查詢失敗（${message(err)}），已重新取得連線設定`);
        session.config = fresh;
      } catch (discoverErr) {
        session.unavailable = `${message(err)}；重新取得金鑰也失敗：${message(discoverErr)}`;
        console.error(`[ratings] pdarts 暫時無法使用：${session.unavailable}`);
        return null;
      }
    }
  }
}
