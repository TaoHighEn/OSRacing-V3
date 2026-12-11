import { badRequest, botApiError, lineUserIdFrom, teamIdFrom } from "@/lib/api/bot-auth";
import { formatWeekdays } from "@/lib/dates";
import { listRacesForPlayer } from "@/lib/memberships";
import { findPlayerByLineUser } from "@/lib/players";

export const dynamic = "force-dynamic";

/** 隊伍所有啟用中的聯賽：?team=<隊伍 ID>。帶 &lineUserId= 時附上該成員的加入狀態。 */
export async function GET(request: Request) {
  const denied = botApiError(request);
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const teamId = teamIdFrom(params.get("team"));
  if (!teamId) return badRequest("缺少 team（隊伍 ID）");
  const lineUserId = lineUserIdFrom(params.get("lineUserId"));
  const player = lineUserId ? await findPlayerByLineUser(teamId, lineUserId) : null;
  const races = await listRacesForPlayer(teamId, player?.id ?? null);
  return Response.json({
    races: races.map((r) => ({
      id: r.id,
      name: r.name,
      weekdays: r.weekdays,
      weekdaysLabel: formatWeekdays(r.weekdays),
      startTime: r.start_time,
      signupDeadline: r.signup_deadline,
      note: r.note,
      nextDate: r.next_date,
      memberCount: r.member_count,
      ...(player ? { membership: r.member ? "member" : (r.request_status ?? "none") } : {}),
    })),
  });
}
