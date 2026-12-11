import { badRequest, botApiError, lineUserIdFrom, teamIdFrom } from "@/lib/api/bot-auth";
import { findPlayerByLineUser } from "@/lib/players";
import { listOpenEventsForPlayer } from "@/lib/rsvp";
import { rosterUrl } from "@/lib/urls";

export const dynamic = "force-dynamic";

/** 成員資料與待回覆的場次：?team=<隊伍 ID>&lineUserId=U... */
export async function GET(request: Request) {
  const denied = botApiError(request);
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const teamId = teamIdFrom(params.get("team"));
  if (!teamId) return badRequest("缺少 team（隊伍 ID）");
  const lineUserId = lineUserIdFrom(params.get("lineUserId"));
  if (!lineUserId) return badRequest("缺少 lineUserId");
  const player = await findPlayerByLineUser(teamId, lineUserId);
  if (!player) return Response.json({ error: "not_registered", message: "尚未註冊" }, { status: 404 });
  const events = await listOpenEventsForPlayer(player.id);
  return Response.json({
    player: { id: player.id, name: player.name, nickname: player.nickname },
    openEvents: events.map((e) => ({
      id: e.id,
      race: e.race_name,
      date: e.event_date,
      startTime: e.start_time,
      deadline: e.deadline_at.toISOString(),
      myStatus: e.status,
      rosterUrl: rosterUrl(e.roster_token),
    })),
  });
}
