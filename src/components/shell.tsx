"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Icon } from "./icons";

const KEY = "osr-nav-collapsed";
const EVENT = "osr-nav-collapsed";

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}
const readCollapsed = () => localStorage.getItem(KEY) === "1";

/**
 * 主控台外框：
 * - 桌機：左側功能欄，可收合成只剩圖示的窄欄（記在瀏覽器）。
 * - 平板／手機：頂端細列＋選單鈕，功能欄以浮動抽屜滑出，點連結、點背景或按 Esc 收起。
 */
export function Shell({ title, sidebar, children }: { title: ReactNode; sidebar: ReactNode; children: ReactNode }) {
  const collapsed = useSyncExternalStore(subscribe, readCollapsed, () => false);
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    openRef.current?.focus();
  }, []);

  const toggleCollapsed = () => {
    localStorage.setItem(KEY, collapsed ? "0" : "1");
    window.dispatchEvent(new Event(EVENT));
  };

  useEffect(() => {
    if (!open) return;
    // 抽屜由 visibility:hidden 轉為可見後才能取得焦點
    const raf = requestAnimationFrame(() => closeRef.current?.focus({ preventScroll: true }));
    document.documentElement.classList.add("nav-lock");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.documentElement.classList.remove("nav-lock");
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  return (
    <div className={`shell${collapsed ? " collapsed" : ""}${open ? " nav-open" : ""}`}>
      <a className="skip-link" href="#main">跳到主要內容</a>
      <header className="topbar">
        <button
          ref={openRef}
          type="button"
          className="icon-btn"
          aria-label="開啟功能選單"
          aria-expanded={open}
          aria-controls="sidebar"
          onClick={() => setOpen(true)}
        >
          <Icon name="menu" size={22} />
        </button>
        <div className="topbar-title">{title}</div>
      </header>
      <div className="nav-backdrop" aria-hidden="true" onClick={close} />
      <aside
        id="sidebar"
        className="sidebar"
        aria-label="功能選單"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("a")) setOpen(false);
        }}
      >
        <button ref={closeRef} type="button" className="icon-btn nav-close" aria-label="收起功能選單" onClick={close}>
          <Icon name="x" size={20} />
        </button>
        {sidebar}
        <button
          type="button"
          className="nav-collapse"
          aria-label={collapsed ? "展開功能欄" : "收合功能欄"}
          title={collapsed ? "展開功能欄" : "收合功能欄"}
          aria-pressed={collapsed}
          onClick={toggleCollapsed}
        >
          <Icon name="panel" />
          <span className="nav-text">收合功能欄</span>
        </button>
      </aside>
      <main className="main" id="main">
        <div className="container">{children}</div>
      </main>
    </div>
  );
}
