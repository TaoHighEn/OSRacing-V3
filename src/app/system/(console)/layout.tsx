import Link from "next/link";
import type { ReactNode } from "react";
import { NavLinks, type NavItem } from "@/app/admin/ui";
import { BrandMark } from "@/components/brand";
import { Icon } from "@/components/icons";
import { sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/system";
import { systemLogoutAction } from "../actions";

export const metadata = { title: "系統管理・飛鏢聯賽排賽系統" };

export default async function SystemLayout({ children }: { children: ReactNode }) {
  await requireSystemAdmin();
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM team_applications WHERE status = 'pending'`;
  const items: NavItem[] = [
    { href: "/system", label: "總覽", icon: "home", exact: true },
    { href: "/system/leagues", label: "聯賽", icon: "target" },
    { href: "/system/accounts", label: "玩家", icon: "users", count: n },
    { href: "/system/settings", label: "官方帳號設定", icon: "chat" },
  ];
  return (
    <div className="shell">
      <aside className="sidebar">
        <Link className="brand" href="/system">
          <BrandMark />
          <span>
            系統管理
            <small>飛鏢聯賽排賽系統</small>
          </span>
        </Link>
        <NavLinks items={items} />
        <div className="spacer" />
        <form action={systemLogoutAction}>
          <button type="submit">
            <Icon name="logout" /> 登出
          </button>
        </form>
      </aside>
      <main className="main">
        <div className="container">{children}</div>
      </main>
    </div>
  );
}
