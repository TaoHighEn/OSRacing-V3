import { dartboardSvg } from "@/lib/dartboard";

/** 品牌標誌：插著飛鏢的靶。 */
export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <span
      className="brand-mark"
      style={{ width: size, height: size }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: dartboardSvg({ size, dart: true }) }}
    />
  );
}
