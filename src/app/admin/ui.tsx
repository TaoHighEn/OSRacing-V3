"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons";

/** 破壞性或會對外發送的操作，送出前先確認。 */
export function ConfirmButton({
  message,
  className,
  formAction,
  name,
  value,
  children,
}: {
  message: string;
  className?: string;
  /** 送出時帶上這個按鈕的 name／value（同一個表單有多個按鈕時區分動作）。 */
  name?: string;
  value?: string;
  /** 同一個表單中送到另一個 Server Action。 */
  formAction?: (formData: FormData) => void | Promise<void>;
  children: ReactNode;
}) {
  return (
    <button
      type="submit"
      className={className}
      formAction={formAction}
      name={name}
      value={value}
      onClick={(e) => {
        if (!window.confirm(message)) e.preventDefault();
      }}
    >
      {children}
    </button>
  );
}

export type NavItem = { href: string; label: string; short?: string; icon: IconName; count?: number; exact?: boolean };

export function NavLinks({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  return items.map((item) => {
    const active = item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
    return (
      <Link
        key={item.href}
        href={item.href}
        className={`nav-link${active ? " active" : ""}`}
        title={item.label}
        aria-current={active ? "page" : undefined}
      >
        <Icon name={item.icon} />
        <span className="nav-text">{item.label}</span>
        {item.count ? <span className="count">{item.count}</span> : null}
      </Link>
    );
  });
}
