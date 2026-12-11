import { timingSafeEqual } from "node:crypto";

/** /api/bot/* 需要 Authorization: Bearer <BOT_API_SECRET>。未設定密鑰時整組 API 關閉。 */
export function botApiError(request: Request): Response | null {
  const secret = process.env.BOT_API_SECRET;
  if (!secret) return Response.json({ error: "disabled", message: "尚未設定 BOT_API_SECRET" }, { status: 503 });
  const header = request.headers.get("authorization") ?? "";
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return Response.json({ error: "unauthorized", message: "API 金鑰不正確" }, { status: 401 });
  }
  return null;
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function lineUserIdFrom(value: unknown): string | null {
  return typeof value === "string" && /^U[0-9a-zA-Z_-]{1,64}$/.test(value) ? value : null;
}

/** 隊伍 ID：?team= 或 body.teamId。 */
export function teamIdFrom(value: unknown): string | null {
  const v = typeof value === "number" ? String(value) : value;
  return typeof v === "string" && /^\d+$/.test(v) ? v : null;
}

export function badRequest(message: string): Response {
  return Response.json({ error: "bad_request", message }, { status: 400 });
}
