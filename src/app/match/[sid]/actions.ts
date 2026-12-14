"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { addAward, confirmMatch, recordGame, removeAward, takeScorer, type MatchChange } from "@/lib/match-day";
import { matchViewer } from "@/lib/match-access";
import { describeTeamPush, notifyChange } from "@/lib/match-notify";
import { getMatchBySid } from "@/lib/matches";

// 每個操作都重新確認瀏覽者代表哪一隊，再交給 match-day.ts 檢查狀態與權限。

function back(sid: string, kind: "error" | "ok", message: string, anchor = ""): never {
  revalidatePath(`/match/${sid}`);
  redirect(`/match/${sid}?${kind}=${encodeURIComponent(message)}${anchor}`);
}

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "").trim();

async function run(sid: string, done: string, anchor: string, action: (matchId: string, teamId: string) => Promise<MatchChange>): Promise<never> {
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
  if (change.uploaded) back(sid, "ok", `勝敗已全部登記，戰績已上傳系統管理員，請雙方隊長確認。${describeTeamPush(pushes)}`);
  back(sid, "ok", pushes.length ? `${done}。${describeTeamPush(pushes)}` : done, anchor);
}

export async function recordGameAction(sid: string, itemId: string, formData: FormData) {
  const winner = text(formData, "winner");
  await run(sid, winner ? "已登記勝敗" : "已清除勝敗", `#game-${itemId}`, (id, team) => recordGame(id, team, itemId, winner));
}

export async function takeScorerAction(sid: string) {
  await run(sid, "已改由本隊登記勝敗", "", takeScorer);
}

export async function addAwardAction(sid: string, itemId: string, formData: FormData) {
  await run(sid, "已新增 Award", `#game-${itemId}`, (id, team) =>
    addAward(id, team, { itemId, playerId: text(formData, "player_id"), code: text(formData, "award"), mark: text(formData, "mark") }),
  );
}

export async function removeAwardAction(sid: string, itemId: string, awardId: string) {
  await run(sid, "已移除 Award", `#game-${itemId}`, (id, team) => removeAward(id, team, awardId));
}

export async function confirmMatchAction(sid: string, revision: number) {
  await run(sid, "本隊已確認，等待對方隊長確認", "", (id, team) => confirmMatch(id, team, revision));
}
