import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons";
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

/** 登入頁左側的主視覺：標語與三個重點。 */
export function LoginHero({ kicker, title, lead, points }: { kicker: string; title: ReactNode; lead: string; points: { icon: IconName; text: string }[] }) {
  return (
    <section className="login-hero" aria-label="系統介紹">
      <div className="kicker">{kicker}</div>
      <h1>{title}</h1>
      <p>{lead}</p>
      <ul className="login-points">
        {points.map((p) => (
          <li key={p.text}>
            <Icon name={p.icon} size={20} />
            {p.text}
          </li>
        ))}
      </ul>
    </section>
  );
}
