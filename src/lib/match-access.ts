import { cookies } from "next/headers";
import { currentTeam } from "./auth";
import { isParticipant, type Match } from "./matches";
import { signLink, verifyLink } from "./secrets";
import { getTeam } from "./teams";
import { appUrl } from "./urls";

// 當日賽事頁的身分。兩隊共用同一個 sid，所以 sid 本身分不出是哪一隊：
// 1. 已登入隊伍主控台 → 以登入的隊伍為準。
// 2. 從隊長的 LINE 進來 → 連結帶有該隊的簽章，驗證後記在只限這場賽事的 cookie，不需要主控台密碼。
// 兩者都沒有時只能瀏覽。

const COOKIE = "osracing_match";
const payload = (sid: string, teamId: string) => `match:${sid}:${teamId}`;

/** 推播給某隊隊長的專屬連結。 */
export function matchEnterUrl(sid: string, teamId: string): string {
  return `${appUrl()}/match/${sid}/enter?t=${teamId}&k=${signLink(payload(sid, teamId))}`;
}

export function verifyMatchLink(sid: string, teamId: string, signature: string): boolean {
  return verifyLink(payload(sid, teamId), signature);
}

export async function rememberMatchTeam(sid: string, teamId: string): Promise<void> {
  (await cookies()).set(COOKIE, `${teamId}.${signLink(payload(sid, teamId))}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: `/match/${sid}`,
    maxAge: 60 * 60 * 24 * 30,
  });
}

/** 目前的瀏覽者代表哪一隊；不是這兩隊的人回傳 null。 */
export async function matchViewer(match: Match): Promise<string | null> {
  const team = await currentTeam();
  if (team && isParticipant(match, team.id)) return team.id;
  const [teamId, signature] = (await cookies()).get(COOKIE)?.value.split(".") ?? [];
  if (!teamId || !signature || !isParticipant(match, teamId)) return null;
  if (!verifyMatchLink(match.sid, teamId, signature)) return null;
  return (await getTeam(teamId))?.disabled_at ? null : teamId;
}
