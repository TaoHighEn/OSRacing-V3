// 飛鏢靶 SVG：後台標誌、網站圖示、LINE Bot 頭像與圖文選單共用。

export const DART = {
  red: "#C8102E",
  green: "#0B7A3E",
  black: "#151515",
  cream: "#F2E6C9",
  wire: "#B8B8B8",
};

const SEGMENTS = 20;
const STEP = 360 / SEGMENTS;

function point(r: number, deg: number): string {
  const rad = ((deg - 90) * Math.PI) / 180;
  return `${(r * Math.cos(rad)).toFixed(2)} ${(r * Math.sin(rad)).toFixed(2)}`;
}

/** 環形扇區：半徑 r1 到 r2、角度 a1 到 a2（0 度在正上方）。 */
function sector(r1: number, r2: number, a1: number, a2: number, fill: string): string {
  return (
    `<path fill="${fill}" d="M ${point(r2, a1)} A ${r2} ${r2} 0 0 1 ${point(r2, a2)} ` +
    `L ${point(r1, a2)} A ${r1} ${r1} 0 0 0 ${point(r1, a1)} Z"/>`
  );
}

/**
 * 依真實比例簡化的飛鏢靶。viewBox 為 -100..100。
 * rim：是否畫外圈黑色數字環（小尺寸圖示時關掉比較清楚）。
 */
export function dartboardSvg({ size = 200, rim = true, dart = false }: { size?: number; rim?: boolean; dart?: boolean } = {}): string {
  const outer = rim ? 84 : 98;
  const k = outer / 86;
  const r = { double: [78 * k, 86 * k], treble: [48 * k, 55 * k], outerBull: 12 * k, bull: 6 * k };
  const parts: string[] = [];
  if (rim) parts.push(`<circle r="100" fill="${DART.black}"/>`);
  for (let i = 0; i < SEGMENTS; i++) {
    const a1 = i * STEP - STEP / 2;
    const a2 = a1 + STEP;
    const dark = i % 2 === 0;
    const single = dark ? DART.black : DART.cream;
    const ring = dark ? DART.red : DART.green;
    parts.push(sector(r.treble[1], r.double[0], a1, a2, single));
    parts.push(sector(r.double[0], r.double[1], a1, a2, ring));
    parts.push(sector(r.outerBull, r.treble[0], a1, a2, single));
    parts.push(sector(r.treble[0], r.treble[1], a1, a2, ring));
  }
  parts.push(`<circle r="${r.outerBull}" fill="${DART.green}"/>`);
  parts.push(`<circle r="${r.bull}" fill="${DART.red}"/>`);
  if (rim) {
    // 鐵絲線
    parts.push(
      [r.double[1], r.double[0], r.treble[1], r.treble[0], r.outerBull]
        .map((rr) => `<circle r="${rr.toFixed(2)}" fill="none" stroke="${DART.wire}" stroke-width="0.6"/>`)
        .join(""),
    );
  }
  if (dart) {
    // 插在靶心的飛鏢：鏢尖在中心，鏢尾朝右上。
    parts.push(
      `<g transform="rotate(40)">` +
        `<path d="M0 0 L1.4 -10 L-1.4 -10 Z" fill="#D1D5DB"/>` +
        `<rect x="-3" y="-34" width="6" height="25" rx="2.5" fill="#1F2937" stroke="#F9FAFB" stroke-width="1"/>` +
        `<rect x="-1.3" y="-56" width="2.6" height="23" fill="#E5E7EB"/>` +
        `<path d="M0 -52 L15 -64 L15 -86 L0 -76 L-15 -86 L-15 -64 Z" fill="${DART.red}" stroke="#FFFFFF" stroke-width="1.5"/>` +
        `</g>`,
    );
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="-100 -100 200 200">${parts.join("")}</svg>`;
}

export function dartboardDataUri(options?: Parameters<typeof dartboardSvg>[0]): string {
  return `data:image/svg+xml;base64,${Buffer.from(dartboardSvg(options)).toString("base64")}`;
}
