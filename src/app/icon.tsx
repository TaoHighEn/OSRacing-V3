import { ImageResponse } from "next/og";
import { dartboardDataUri } from "@/lib/dartboard";

export const size = { width: 64, height: 64 };
export const contentType = "image/png";

/** 瀏覽器分頁圖示：飛鏢靶。 */
export default function Icon() {
  return new ImageResponse(
    // eslint-disable-next-line @next/next/no-img-element
    <img src={dartboardDataUri({ size: 64, rim: false })} width={64} height={64} alt="" />,
    size,
  );
}
