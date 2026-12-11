"use client";

import { useEffect } from "react";

/** 聊天有新訊息時捲到最底。 */
export function ScrollToBottom({ target, count }: { target: string; count: number }) {
  useEffect(() => {
    const el = document.getElementById(target);
    if (el) el.scrollTop = el.scrollHeight;
  }, [target, count]);
  return null;
}
