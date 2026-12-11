const COLORS = ["#c8102e", "#0f766e", "#7c3aed", "#b45309", "#1d4ed8", "#be185d", "#15803d", "#334155", "#0e7490", "#9333ea"];

function hash(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h;
}

/** 以名稱首字與固定顏色顯示的頭像。 */
export function Avatar({ name, small }: { name: string; small?: boolean }) {
  const initial = [...name.trim()][0] ?? "?";
  return (
    <span
      className={`avatar${small ? " sm" : ""}`}
      style={{ "--av": COLORS[hash(name) % COLORS.length] } as React.CSSProperties}
      aria-hidden="true"
    >
      {initial.toUpperCase()}
    </span>
  );
}
