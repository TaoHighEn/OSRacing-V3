import { timingSafeEqual } from "node:crypto";
import { runDailyWork } from "@/lib/clock";

export const dynamic = "force-dynamic";

function authorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 時鐘醒來時（各隊的登記開始時間，以及每天 10:00）由佇列呼叫（見 forwardWakeToProduction）。也可手動呼叫。 */
export async function GET(request: Request) {
  if (!authorized(request.headers.get("authorization"))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const results = await runDailyWork();
  console.log("[clock] 發送結果：", JSON.stringify(results));
  const failed = results.some((r) => r.status === "failed");
  return Response.json({ results }, { status: failed ? 500 : 200 });
}
