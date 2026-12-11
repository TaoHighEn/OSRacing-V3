import { ImageResponse } from "next/og";
import { dartboardDataUri } from "@/lib/dartboard";

/** LINE 官方帳號頭像（640×640）。LINE API 無法更換頭像，請下載後到 LINE Official Account Manager 上傳。 */
export function GET() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "radial-gradient(circle at 30% 25%, #1f2a1f 0%, #0b0f0c 70%)",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={dartboardDataUri({ size: 520, dart: true })} width={520} height={520} alt="" />
      </div>
    ),
    {
      width: 640,
      height: 640,
      headers: { "Content-Disposition": 'inline; filename="osracing-line-icon.png"' },
    },
  );
}
