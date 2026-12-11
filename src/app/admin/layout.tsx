import Link from "next/link";
import type { ReactNode } from "react";
import { BrandMark } from "@/components/brand";
import { Icon } from "@/components/icons";
import { currentTeam, requireAdmin } from "@/lib/auth";
import { isDryRun } from "@/lib/line";
import { countPendingApplications } from "@/lib/accounts";
import { countPendingRequests } from "@/lib/memberships";
import { MANUAL_URL } from "@/lib/urls";
import { logoutAction } from "./actions";
import { NavLinks, type NavItem } from "./ui";

export async function generateMetadata() {
  const team = await currentTeam();
  return { title: team ? `${team.name}・飛鏢聯賽主控台` : "飛鏢聯賽主控台" };
}

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const team = await requireAdmin();
  const [pending, applications] = await Promise.all([countPendingRequests(team.id), countPendingApplications(team.id)]);
  const items: NavItem[] = [
    { href: "/admin", label: "總覽", icon: "home", exact: true },
    { href: "/admin/races", label: "聯賽", icon: "target" },
    { href: "/admin/players", label: "成員", icon: "users" },
    { href: "/admin/applications", label: "入隊申請", icon: "flag", count: applications },
    { href: "/admin/requests", label: "聯賽申請", icon: "inbox", count: pending },
    { href: "/admin/rosters", label: "場次紀錄", icon: "list" },
    { href: "/admin/settings", label: "設定", icon: "chat" },
  ];

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link className="brand" href="/admin">
          <BrandMark />
          <span>
            {team.name}
            <small>飛鏢聯賽主控台・{team.login}</small>
          </span>
        </Link>
        <NavLinks items={items} />
        <div className="nav-sep" />
        <a className="nav-link" href={MANUAL_URL} target="_blank" rel="noopener noreferrer">
          <Icon name="note" />
          <span>操作手冊 ↗</span>
        </a>
        {isDryRun() && (
          <>
            <Link className="nav-link" href="/dev/bot">
              <Icon name="bot" />
              <span>LINE 模擬器</span>
            </Link>
          </>
        )}
        <div className="spacer" />
        <form action={logoutAction}>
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
