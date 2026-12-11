// 模擬器用的 Flex Message 簡易渲染器，只支援 bot/messages.ts 用到的元件。
import type { CSSProperties, ReactNode } from "react";

type Node = Record<string, any>;
type Postback = (data: string, displayText?: string) => (formData: FormData) => Promise<void>;

const SIZE: Record<string, number> = { xxs: 10, xs: 11, sm: 13, md: 15, lg: 17, xl: 21, xxl: 26 };
const GAP: Record<string, number> = { none: 0, xs: 2, sm: 4, md: 8, lg: 12, xl: 16, xxl: 20 };

function px(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  return v.endsWith("px") ? v : GAP[v] !== undefined ? `${GAP[v]}px` : undefined;
}

function render(node: Node, postback: Postback, key: number | string, parentLayout?: string): ReactNode {
  // LINE 的 flex 0 表示依內容寬度，不是寬度 0。
  const flex = node.flex !== undefined ? { flex: node.flex === 0 ? "0 0 auto" : node.flex } : parentLayout === "horizontal" || parentLayout === "baseline" ? { flex: 1 } : {};
  const margin = node.margin ? { marginTop: px(node.margin) } : {};
  switch (node.type) {
    case "box": {
      const dir = node.layout === "vertical" ? "column" : "row";
      const style: CSSProperties = {
        display: "flex",
        flexDirection: dir,
        alignItems: node.layout === "baseline" ? "baseline" : dir === "row" ? "center" : undefined,
        gap: px(node.spacing),
        background: node.backgroundColor,
        padding: px(node.paddingAll),
        paddingLeft: px(node.paddingStart),
        paddingRight: px(node.paddingEnd),
        paddingTop: px(node.paddingTop),
        paddingBottom: px(node.paddingBottom),
        borderRadius: node.cornerRadius?.endsWith?.("px") && parseInt(node.cornerRadius) >= 50 ? "50%" : px(node.cornerRadius),
        width: node.width,
        height: node.height,
        justifyContent: node.justifyContent,
        minWidth: 0,
        ...flex,
        ...margin,
      };
      const children = (node.contents ?? []).map((c: Node, i: number) => render(c, postback, i, node.layout));
      // 可點的整列（例如成員名冊的一列）
      if (node.action?.type === "postback") {
        return (
          <form key={key} action={postback(node.action.data, node.action.displayText)} style={{ margin: 0, ...margin }}>
            <button type="submit" style={{ ...style, width: "100%", border: 0, borderRadius: 0, background: "transparent", padding: style.padding ?? 0, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom, textAlign: "left", font: "inherit", cursor: "pointer", minHeight: 0 }}>
              {children}
            </button>
          </form>
        );
      }
      return (
        <div key={key} style={style}>
          {children}
        </div>
      );
    }
    case "text":
      return (
        <div
          key={key}
          style={{
            color: node.color ?? "#111",
            fontSize: SIZE[node.size ?? "md"],
            fontWeight: node.weight === "bold" ? 700 : 400,
            textAlign: node.align,
            whiteSpace: node.wrap ? "pre-wrap" : "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            minWidth: 0,
            ...flex,
            ...margin,
          }}
        >
          {node.text}
        </div>
      );
    case "separator":
      return <hr key={key} style={{ border: 0, borderTop: `1px solid ${node.color ?? "#ddd"}`, width: "100%", margin: `${px(node.margin) ?? "0"} 0 0` }} />;
    case "button": {
      const style: CSSProperties =
        node.style === "primary"
          ? { background: node.color ?? "#17c950", borderColor: "transparent", color: "#fff" }
          : node.style === "secondary"
            ? { background: "#eef0f3", borderColor: "transparent", color: "#111" }
            : { background: "transparent", borderColor: "transparent", color: "#42659a" };
      const action = node.action;
      const wrap = { ...flex, ...margin, minWidth: 0 };
      if (action.type === "uri") {
        return (
          <a key={key} href={action.uri} target="_blank" rel="noreferrer" className="button fx-btn" style={{ ...style, ...wrap }}>
            {action.label}
          </a>
        );
      }
      return (
        <form key={key} action={postback(action.data ?? action.text, action.displayText)} style={wrap}>
          <button type="submit" className="fx-btn" style={style}>{action.label}</button>
        </form>
      );
    }
    default:
      return null;
  }
}

function Bubble({ node, postback }: { node: Node; postback: Postback }) {
  return (
    <div className={`fx-bubble${node.size === "mega" ? " mega" : ""}`}>
      {node.header && render(node.header, postback, "h")}
      {node.body && render(node.body, postback, "b")}
      {node.footer && render(node.footer, postback, "f")}
    </div>
  );
}

export function FlexView({ contents, postback }: { contents: Node; postback: Postback }) {
  if (contents.type === "carousel") {
    return (
      <div className="carousel">
        {contents.contents.map((b: Node, i: number) => <Bubble key={i} node={b} postback={postback} />)}
      </div>
    );
  }
  return <Bubble node={contents} postback={postback} />;
}
