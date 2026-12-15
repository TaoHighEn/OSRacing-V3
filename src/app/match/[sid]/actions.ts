"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { confirmMatch, saveMatchEntries, submitResult, takeScorer, type MatchChange, type MatchEntries } from "@/lib/match-day";
import { matchViewer } from "@/lib/match-access";
import { describeTeamPush, notifyChange } from "@/lib/match-notify";
import { getMatchBySid } from "@/lib/matches";

// 每個操作都重新確認瀏覽者代表哪一隊，再交給 match-day.ts 檢查狀態與權限。

function back(sid: string, kind: "error" | "ok", message: string, anchor = ""): never {
  revalidatePath(`/match/${sid}`);
  redirect(`/match/${sid}?${kind}=${encodeURIComponent(message)}${anchor}`);
}

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "").trim();

async function run(
  sid: string,
  done: string,
  anchor: string,
  action: (matchId: string, teamId: string) => Promise<MatchChange>,
  doneText?: () => string,
): Promise<never> {
  const match = await getMatchBySid(sid);
  if (!match) redirect("/");
  const teamId = await matchViewer(match);
  if (!teamId) back(sid, "error", "請先登入隊伍主控台，或從隊長的 LINE 通知開啟，才能登記");
  let change: MatchChange;
  try {
    change = await action(match.id, teamId);
  } catch (err) {
    back(sid, "error", err instanceof Error ? err.message : String(err), anchor);
  }
  const pushes = await notifyChange(change);
  if (change.confirmed) back(sid, "ok", "雙方都已確認，本場已列入歷史賽事");
  if (change.uploaded) back(sid, "ok", `戰績已送出並上傳系統管理員，請雙方隊長確認。${describeTeamPush(pushes)}`);
  const message = doneText ? doneText() : done;
  back(sid, "ok", pushes.length ? `${message}。${describeTeamPush(pushes)}` : message, anchor);
}

/** 讀取當日賽事表單的 entries（JSON）：有變更的勝敗、要新增與移除的本隊 Award。 */
function parseEntries(formData: FormData): MatchEntries | null {
  try {
    const raw = JSON.parse(text(formData, "entries")) as Partial<MatchEntries>;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    return {
      winners: (Array.isArray(raw.winners) ? raw.winners : []).map((w) => ({
        itemId: str(w?.itemId),
        games: (Array.isArray(w?.games) ? w.games : []).map((g: unknown) => (typeof g === "string" && g ? g : null)),
      })),
      addAwards: (Array.isArray(raw.addAwards) ? raw.addAwards : []).map((a) => ({
        itemId: str(a?.itemId), playerId: str(a?.playerId), code: str(a?.code), mark: str(a?.mark), times: str(a?.times),
      })),
      removeAwards: (Array.isArray(raw.removeAwards) ? raw.removeAwards : []).map(str),
    };
  } catch {
    return null;
  }
}

/** 「儲存」：勝敗與本隊 Award 一次寫入（只是暫存，負責登記的隊長全部填完再送出戰績）。 */
export async function saveEntriesAction(sid: string, formData: FormData) {
  const entries = parseEntries(formData);
  if (!entries) back(sid, "error", "資料不正確，請重新整理後再試");
  let changed = false;
  await run(sid, "", "", async (id, team) => {
    const result = await saveMatchEntries(id, team, entries);
    changed = result.changed;
    return result;
  }, () => (changed ? "已儲存，尚未送出" : "沒有變更"));
}

export async function takeScorerAction(sid: string) {
  await run(sid, "已改由本隊登記勝敗", "", takeScorer);
}

/** revision：浮動視窗裡核對的版本。 */
export async function submitResultAction(sid: string, revision: number) {
  await run(sid, "戰績已送出", "", (id, team) => submitResult(id, team, revision));
}

export async function confirmMatchAction(sid: string, revision: number) {
  await run(sid, "本隊已確認，等待對方隊長確認", "", (id, team) => confirmMatch(id, team, revision));
}
