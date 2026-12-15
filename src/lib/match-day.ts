import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { writeMatchHandicaps } from "./handicap/store";
import { getLineup, getLineupEvent } from "./leagues";
import { AWARD_TIMES_MAX, type MatchStatus } from "./matches";
import { gameStates, isTiebreak } from "./item-games";

// 當日賽事的所有異動。每個操作都走 withMatch()：鎖住這場賽事、檢查身分與狀態，再執行。
//
// 狀態：scheduled 等待兩隊排賽 → ready 比賽中 → review 戰績已送出 → confirmed 雙方同意，列入歷史賽事。
// 比賽中登記的勝敗與 Award 只是暫存，負責登記的隊長核對後按「送出戰績」才進入 review 並通知雙方。
// review 時仍可更正：改 Award，已確認的一方要重新確認；改勝敗則退回 ready，要重新送出。confirmed 之後不能再改。
//
// 操作本身不發通知，只回傳發生了什麼事（MatchChange），由 match-notify.ts 推播。

export type MatchChange = {
  matchId: string;
  /** 兩隊排賽剛交換完成。 */
  exchanged: boolean;
  /** 戰績剛送出：上傳到系統管理員並請雙方確認。 */
  uploaded: boolean;
  /** 已經確認、但因戰績變更需要重新確認的隊伍。 */
  voided: string[];
  /** 雙方都已確認，列入歷史賽事。 */
  confirmed: boolean;
};

type LockedMatch = {
  id: string;
  status: MatchStatus;
  league_id: string;
  league_status: string;
  home_team_id: string;
  away_team_id: string;
  scorer_team_id: string;
  revision: number;
};

/** 目前狀態不允許這個操作時的說明。 */
const DENIED: Record<MatchStatus, string> = {
  scheduled: "兩隊都送出排賽後才能登記",
  ready: "兩隊排賽已交換、比賽進行中，不能執行這個操作",
  review: "戰績已上傳，等待雙方確認",
  confirmed: "這場已列入歷史賽事，結果不能再修改，如有疑問請洽系統管理員",
};

/** 網頁表單帶來的 ID 會直接進 BIGINT 參數，先擋掉非數字。 */
function requireIds(...ids: string[]): void {
  if (ids.some((id) => !/^\d{1,18}$/.test(id))) throw new Error("資料不正確");
}

async function withMatch(
  matchId: string,
  teamId: string,
  allowed: MatchStatus[],
  run: (tx: TransactionSql, match: LockedMatch, change: MatchChange) => Promise<void>,
): Promise<MatchChange> {
  requireIds(matchId, teamId);
  return sql.begin(async (tx) => {
    const [match] = await tx<LockedMatch[]>`
      SELECT m.id, m.status, d.league_id, l.status AS league_status, m.home_team_id, m.away_team_id, m.scorer_team_id, m.revision
      FROM league_matches m JOIN league_rounds d ON d.id = m.round_id JOIN leagues l ON l.id = d.league_id
      WHERE m.id = ${matchId} FOR UPDATE OF m`;
    if (!match) throw new Error("找不到賽事");
    if (teamId !== match.home_team_id && teamId !== match.away_team_id) throw new Error("這不是你的隊伍的賽事");
    if (!allowed.includes(match.status)) throw new Error(DENIED[match.status]);
    if (match.league_status !== "active") throw new Error("聯賽已完賽，不能再登記");
    const change: MatchChange = { matchId, exchanged: false, uploaded: false, voided: [], confirmed: false };
    await run(tx, match, change);
    return change;
  });
}

// ---- 排賽 -------------------------------------------------------------------

/**
 * 把隊內排好的出賽安排送到系統。對手還沒送出前可以重送；兩隊都送出後交換並固定，
 * 之後要換人需請系統管理員退回。
 */
export async function submitLineup(teamId: string, eventId: string): Promise<MatchChange> {
  const event = await getLineupEvent(teamId, eventId);
  if (!event) throw new Error("找不到場次");
  if (!event.match_id) throw new Error("這個場次沒有對戰，不需要送出排賽");
  const lineup = await getLineup(event.id);
  if (lineup.length === 0) throw new Error("還沒有排任何人上場，請先儲存出賽安排");
  return withMatch(event.match_id, teamId, ["scheduled"], async (tx, match, change) => {
    await tx`DELETE FROM match_lineups WHERE match_id = ${match.id} AND team_id = ${teamId}`;
    await tx`INSERT INTO match_lineups (match_id, team_id) VALUES (${match.id}, ${teamId})`;
    await tx`
      INSERT INTO match_lineup_players ${tx(
        lineup.map((l) => ({
          match_id: match.id,
          team_id: teamId,
          item_id: l.item_id,
          slot: l.slot,
          player_id: l.player_id,
          player_label: l.label,
        })),
      )}`;
    const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM match_lineups WHERE match_id = ${match.id}`;
    if (n === 2) {
      await tx`UPDATE league_matches SET status = 'ready', lineups_exchanged_at = now() WHERE id = ${match.id}`;
      // 兩隊上場選手確定了，依等級與聯賽讓分設定寫入每位選手的起始分數。
      await writeMatchHandicaps(tx, match.id);
      change.exchanged = true;
    }
  });
}

/** 系統管理員退回某隊的排賽（臨時換人、排錯）。已經開始登記戰績就不能退。 */
export async function returnLineup(matchId: string, teamId: string): Promise<MatchChange> {
  return withMatch(matchId, teamId, ["scheduled", "ready"], async (tx, match) => {
    const played = await tx`
      SELECT 1 FROM match_games WHERE match_id = ${match.id}
      UNION ALL SELECT 1 FROM match_awards WHERE match_id = ${match.id} LIMIT 1`;
    if (played.length > 0) throw new Error("已經開始登記戰績，不能退回排賽");
    const removed = await tx`DELETE FROM match_lineups WHERE match_id = ${match.id} AND team_id = ${teamId} RETURNING team_id`;
    if (removed.length === 0) throw new Error("這一隊還沒有送出排賽");
    await tx`DELETE FROM match_handicaps WHERE match_id = ${match.id}`;
    await tx`UPDATE league_matches SET status = 'scheduled', lineups_exchanged_at = NULL WHERE id = ${match.id}`;
  });
}

// ---- 勝敗與 Award --------------------------------------------------------------

/** 戰績變更後：版本加一、清掉已有的確認。reopen：退回比賽中，要重新送出。 */
async function afterRecordChange(tx: TransactionSql, match: LockedMatch, change: MatchChange, reopen = false): Promise<void> {
  const voided = await tx<{ team_id: string }[]>`
    DELETE FROM match_confirmations WHERE match_id = ${match.id} RETURNING team_id`;
  await tx`UPDATE league_matches SET revision = revision + 1 WHERE id = ${match.id}`;
  if (reopen && match.status === "review") {
    // 重新送出時會再通知雙方，這裡不另外通知。
    await tx`UPDATE league_matches SET status = 'ready', submitted_at = NULL WHERE id = ${match.id}`;
  } else {
    change.voided = voided.map((v) => v.team_id);
  }
}

/** 送出戰績：只有負責登記的那一隊可以送，勝敗要全部填完。revision 是浮動視窗裡核對的版本。 */
export async function submitResult(matchId: string, teamId: string, revision: number): Promise<MatchChange> {
  return withMatch(matchId, teamId, ["ready"], async (tx, match, change) => {
    if (match.scorer_team_id !== teamId) throw new Error("目前由對方隊長登記勝敗，請由對方送出，或先按「改由本隊登記」");
    if (match.revision !== revision) throw new Error("戰績剛剛有變更，請重新核對後再送出");
    const missing = await tx`
      SELECT 1 FROM league_items i WHERE i.league_id = ${match.league_id}
        AND NOT EXISTS (SELECT 1 FROM match_item_winners w WHERE w.match_id = ${match.id} AND w.item_id = i.id)`;
    if (missing.length > 0) throw new Error(`還有 ${missing.length} 局沒有登記完勝敗，不能送出`);
    await tx`UPDATE league_matches SET status = 'review', submitted_at = now() WHERE id = ${match.id}`;
    change.uploaded = true;
  });
}

/**
 * 把一局各場的勝隊改成 desired（依場次，null 表示未登記），回傳是否有變更。
 * 一局有 3 場時，第 3 場是 1:1 時的加賽：前兩場各贏一場才能登記（strictGameNo 是正要登記的場次，是加賽而不需要時報錯；其他情況直接略過），
 * 前兩場改成同一隊贏（或清除）時，已登記的加賽一併清除。
 */
async function setItemWinners(
  tx: TransactionSql,
  match: LockedMatch,
  itemId: string,
  desired: (string | null)[],
  strictGameNo: number | null,
): Promise<boolean> {
  requireIds(itemId);
  if (desired.some((w) => w && w !== match.home_team_id && w !== match.away_team_id)) throw new Error("勝隊不正確");
  const [item] = await tx<{ total: number }[]>`
    SELECT GREATEST((SELECT count(*) FROM league_item_games g WHERE g.item_id = i.id), 1)::int AS total
    FROM league_items i WHERE i.id = ${itemId} AND i.league_id = ${match.league_id}`;
  if (!item) throw new Error("找不到比賽項目");
  const rows = await tx<{ game_no: number; winner_team_id: string }[]>`
    SELECT game_no, winner_team_id FROM match_games WHERE match_id = ${match.id} AND item_id = ${itemId}`;
  const before = Array.from({ length: item.total }, (_, i) => rows.find((r) => r.game_no === i + 1)?.winner_team_id ?? null);
  const after = Array.from({ length: item.total }, (_, i) => desired[i] ?? null);
  // 加賽不需要時清掉（使用者正要登記不需要的加賽時，回報錯誤）
  for (const [i, state] of gameStates(item.total, after).entries()) {
    if (state !== "waiting" && state !== "skipped") continue;
    if (after[i] && strictGameNo === i + 1 && isTiebreak(item.total, i + 1)) throw new Error("前兩場各贏一場（1:1）時才需要加賽");
    after[i] = null;
  }
  if (after.every((w, i) => w === before[i])) return false;
  for (const [i, w] of after.entries()) {
    if (w === before[i]) continue;
    if (w) {
      await tx`
        INSERT INTO match_games (match_id, item_id, game_no, winner_team_id) VALUES (${match.id}, ${itemId}, ${i + 1}, ${w})
        ON CONFLICT (match_id, item_id, game_no) DO UPDATE SET winner_team_id = EXCLUDED.winner_team_id, recorded_at = now()`;
    } else {
      await tx`DELETE FROM match_games WHERE match_id = ${match.id} AND item_id = ${itemId} AND game_no = ${i + 1}`;
    }
  }
  return true;
}

async function currentWinners(tx: TransactionSql, match: LockedMatch, itemId: string): Promise<(string | null)[]> {
  const rows = await tx<{ game_no: number; winner_team_id: string }[]>`
    SELECT game_no, winner_team_id FROM match_games WHERE match_id = ${match.id} AND item_id = ${itemId}`;
  return Array.from({ length: 3 }, (_, i) => rows.find((r) => r.game_no === i + 1)?.winner_team_id ?? null);
}

function requireScorer(match: LockedMatch, teamId: string): void {
  if (match.scorer_team_id !== teamId) throw new Error("目前由對方隊長登記勝敗，需要的話請先按「改由本隊登記」");
}

/** 登記一局中某一場的勝隊；winnerId 為空字串表示清除。只有負責登記的那一隊可以操作。 */
export async function recordGame(matchId: string, teamId: string, itemId: string, winnerId: string, gameNo = 1): Promise<MatchChange> {
  requireIds(itemId);
  return withMatch(matchId, teamId, ["ready", "review"], async (tx, match, change) => {
    requireScorer(match, teamId);
    if (!Number.isInteger(gameNo) || gameNo < 1 || gameNo > 3) throw new Error("找不到這一場");
    const desired = await currentWinners(tx, match, itemId);
    desired[gameNo - 1] = winnerId || null;
    const [{ total }] = await tx<{ total: number }[]>`
      SELECT GREATEST(count(*), 1)::int AS total FROM league_item_games WHERE item_id = ${itemId}`;
    if (gameNo > total) throw new Error("找不到這一場");
    if (await setItemWinners(tx, match, itemId, desired, gameNo)) await afterRecordChange(tx, match, change, true);
  });
}

/** 勝敗由單一隊長登記：預設主隊，另一隊可以接手。 */
export async function takeScorer(matchId: string, teamId: string): Promise<MatchChange> {
  return withMatch(matchId, teamId, ["ready", "review"], async (tx, match) => {
    await tx`UPDATE league_matches SET scorer_team_id = ${teamId} WHERE id = ${match.id}`;
  });
}

export type AwardInput = { itemId: string; playerId: string; code: string; mark: string; times: string };

/** 新增自己隊員的 Award。只能選這一局有上場的人；MARK 必須是 5～9；OFF 以外的項目要填次數 1～10。 */
async function insertAward(tx: TransactionSql, match: LockedMatch, teamId: string, input: AwardInput): Promise<void> {
  requireIds(input.itemId, input.playerId);
  const [type] = await tx<{ needs_value: boolean; has_count: boolean }[]>`SELECT needs_value, has_count FROM award_types WHERE code = ${input.code}`;
  if (!type) throw new Error("請選擇 Award 項目");
  if (type.needs_value && !/^[5-9]$/.test(input.mark)) throw new Error(`${input.code} 請輸入 5、6、7、8 或 9`);
  const mark = type.needs_value ? Number(input.mark) : null;
  if (type.has_count && !/^([1-9]|10)$/.test(input.times)) throw new Error(`${input.code} 的次數請輸入 1～${AWARD_TIMES_MAX}`);
  const times = type.has_count ? Number(input.times) : 1;
  const inserted = await tx`
    INSERT INTO match_awards (match_id, team_id, item_id, player_id, player_label, award_code, mark_value, times)
    SELECT lp.match_id, lp.team_id, lp.item_id, lp.player_id, lp.player_label, ${input.code}, ${mark}::smallint, ${times}::smallint
    FROM match_lineup_players lp
    WHERE lp.match_id = ${match.id} AND lp.team_id = ${teamId} AND lp.item_id = ${input.itemId} AND lp.player_id = ${input.playerId}
    LIMIT 1
    RETURNING id`;
  if (inserted.length === 0) throw new Error("請選擇這一局有上場的本隊隊員");
}

async function deleteAward(tx: TransactionSql, match: LockedMatch, teamId: string, awardId: string): Promise<void> {
  requireIds(awardId);
  const removed = await tx`
    DELETE FROM match_awards WHERE id = ${awardId} AND match_id = ${match.id} AND team_id = ${teamId} RETURNING id`;
  if (removed.length === 0) throw new Error("找不到這筆 Award，或不是本隊的紀錄（可能已被移除，請重新整理）");
}

export async function addAward(matchId: string, teamId: string, input: AwardInput): Promise<MatchChange> {
  return withMatch(matchId, teamId, ["ready", "review"], async (tx, match, change) => {
    await insertAward(tx, match, teamId, input);
    await afterRecordChange(tx, match, change);
  });
}

export async function removeAward(matchId: string, teamId: string, awardId: string): Promise<MatchChange> {
  return withMatch(matchId, teamId, ["ready", "review"], async (tx, match, change) => {
    await deleteAward(tx, match, teamId, awardId);
    await afterRecordChange(tx, match, change);
  });
}

export type MatchEntries = {
  /** 有變更的局：各場的勝隊（依場次，null 表示未登記）。只有負責登記勝敗的隊伍可以帶。 */
  winners: { itemId: string; games: (string | null)[] }[];
  addAwards: AwardInput[];
  removeAwards: string[];
};

/**
 * 當日賽事頁的「儲存」：勝敗與本隊 Award 一次寫入，任何一筆不合規定就全部不存。
 * 有變更才把版本加一、清掉已有的確認；勝敗有變更且已送出時，退回比賽中要重新送出。回傳是否有變更。
 */
export async function saveMatchEntries(matchId: string, teamId: string, input: MatchEntries): Promise<MatchChange & { changed: boolean }> {
  let changed = false;
  const change = await withMatch(matchId, teamId, ["ready", "review"], async (tx, match, change) => {
    if (input.winners.length > 0) requireScorer(match, teamId);
    let winnersChanged = false;
    for (const w of input.winners) {
      if (w.games.length > 3) throw new Error("找不到這一場");
      if (await setItemWinners(tx, match, w.itemId, w.games, null)) winnersChanged = true;
    }
    for (const id of input.removeAwards) await deleteAward(tx, match, teamId, id);
    for (const award of input.addAwards) await insertAward(tx, match, teamId, award);
    changed = winnersChanged || input.removeAwards.length > 0 || input.addAwards.length > 0;
    if (changed) await afterRecordChange(tx, match, change, winnersChanged);
  });
  return { ...change, changed };
}

// ---- 確認 -------------------------------------------------------------------

/**
 * 隊長同意戰績。revision 是畫面上看到的版本，送出時若已被更改就要重新檢視。
 * 雙方都同意後列入歷史賽事；聯賽的賽事全部完成時自動完賽。
 */
export async function confirmMatch(matchId: string, teamId: string, revision: number): Promise<MatchChange> {
  return withMatch(matchId, teamId, ["review"], async (tx, match, change) => {
    if (match.revision !== revision) throw new Error("戰績剛剛有變更，請重新檢視後再確認");
    await tx`INSERT INTO match_confirmations (match_id, team_id) VALUES (${match.id}, ${teamId}) ON CONFLICT DO NOTHING`;
    const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM match_confirmations WHERE match_id = ${match.id}`;
    if (n < 2) return;
    await tx`UPDATE league_matches SET status = 'confirmed', confirmed_at = now() WHERE id = ${match.id}`;
    change.confirmed = true;
    // 先鎖聯賽再檢查：最後兩場同時確認時，後到的一方看得到前一場的結果。
    await tx`SELECT 1 FROM leagues WHERE id = ${match.league_id} FOR UPDATE`;
    await tx`
      UPDATE leagues SET status = 'finished', finished_at = now()
      WHERE id = ${match.league_id} AND status = 'active' AND NOT EXISTS (
        SELECT 1 FROM league_matches o JOIN league_rounds d ON d.id = o.round_id
        WHERE d.league_id = ${match.league_id} AND o.status <> 'confirmed')`;
  });
}
