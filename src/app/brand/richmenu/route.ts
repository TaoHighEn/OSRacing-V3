import { renderRichMenuImage, type MenuKind } from "@/lib/richmenu";

/** 圖文選單圖片預覽（2500×843）。?kind=team（預設）| player | admin */
export async function GET(request: Request) {
  const kind = new URL(request.url).searchParams.get("kind");
  try {
    return await renderRichMenuImage(kind === "player" || kind === "admin" ? (kind as MenuKind) : "team");
  } catch (err) {
    return new Response(err instanceof Error ? err.message : String(err), { status: 502 });
  }
}
