import { badRequest, botApiError, lineUserIdFrom, readJson } from "@/lib/api/bot-auth";
import { formatInstant } from "@/lib/dates";
import { LINEUP_LOCKED_TEXT } from "@/lib/entries";
import { expiredText, respondToEvent } from "@/lib/rsvp";
import { rosterUrl } from "@/lib/urls";

export const dynamic = "force-dynamic";

/**
 * 回覆是否參加：{ "lineUserId": "U...", "status": "yes" | "no" }
 * 截止後一律回 410 Gone（error: "expired"），與 LINE 按鈕的判斷相同。
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = botApiError(request);
  if (denied) return denied;
  const { id } = await params;
  if (!/^\d+$/.test(id)) return badRequest("場次 ID 不正確");
  const body = await readJson(request);
  const lineUserId = lineUserIdFrom(body.lineUserId);
  if (!lineUserId) return badRequest("缺少 lineUserId");
  if (body.status !== "yes" && body.status !== "no") return badRequest("status 必須是 yes 或 no");

  const result = await respondToEvent(lineUserId, id, body.status, "api");
  switch (result.kind) {
    case "ok":
      return Response.json({
        status: result.status,
        message: result.status === "yes" ? "已登記參加" : "已登記不參加",
        counts: result.counts,
        deadline: result.event.deadline_at.toISOString(),
        rosterUrl: rosterUrl(result.event.roster_token),
      });
    case "expired":
      return Response.json(
        {
          error: "expired",
          message: `已過期：${expiredText(result.event, result.status)}`,
          joined: false,
          deadline: result.event.deadline_at.toISOString(),
          deadlineLabel: formatInstant(result.event.deadline_at),
          rosterUrl: rosterUrl(result.event.roster_token),
        },
        { status: 410 },
      );
    case "locked":
      return Response.json({ error: "locked", message: LINEUP_LOCKED_TEXT }, { status: 409 });
    case "not_member":
      return Response.json({ error: "not_member", message: "不是這個聯賽的成員" }, { status: 403 });
    case "not_registered":
      return Response.json({ error: "not_registered", message: "尚未註冊" }, { status: 403 });
    case "not_found":
      return Response.json({ error: "not_found", message: "找不到這個場次" }, { status: 404 });
  }
}
