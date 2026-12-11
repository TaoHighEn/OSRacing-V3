import { badRequest, botApiError, lineUserIdFrom, readJson } from "@/lib/api/bot-auth";
import { requestJoin } from "@/lib/memberships";
import { sql } from "@/lib/db";
import { findPlayerByLineUser } from "@/lib/players";

export const dynamic = "force-dynamic";

/** 申請加入聯賽：{ "lineUserId": "U..." } */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = botApiError(request);
  if (denied) return denied;
  const { id } = await params;
  if (!/^\d+$/.test(id)) return badRequest("聯賽 ID 不正確");
  const lineUserId = lineUserIdFrom((await readJson(request)).lineUserId);
  if (!lineUserId) return badRequest("缺少 lineUserId");
  // 聯賽屬於哪一隊，成員就要是那一隊的。
  const [race] = await sql<{ team_id: string }[]>`SELECT team_id FROM races WHERE id = ${id}`;
  if (!race) return Response.json({ error: "not_found", message: "找不到這個聯賽" }, { status: 404 });
  const player = await findPlayerByLineUser(race.team_id, lineUserId);
  if (!player) return Response.json({ error: "not_registered", message: "尚未註冊" }, { status: 403 });

  const result = await requestJoin(race.team_id, player.id, id);
  switch (result.kind) {
    case "not_found":
      return Response.json({ error: "not_found", message: "找不到這個聯賽" }, { status: 404 });
    case "requested":
      return Response.json({ status: "pending", message: "已送出申請，等待審核" }, { status: 201 });
    case "already_pending":
      return Response.json({ status: "pending", message: "申請審核中" });
    case "already_member":
      return Response.json({ status: "member", message: "已是聯賽成員" });
  }
}
