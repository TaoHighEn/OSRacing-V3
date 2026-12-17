// LINE 訊息樣式。所有對使用者顯示的文字集中在這裡。
import { formatDate, formatInstant, formatWeekdays } from "../dates";
import { playerLabel, type Player } from "../db";
import type { MemberDetail, MemberSummary } from "../members";
import type { JoinResult, RaceForUser } from "../memberships";
import type { Counts, EventSummary, OpenEventForPlayer } from "../rsvp";
import { expiredText } from "../rsvp";
import type { LineMessage } from "../line";
import { versus, venueText, type EventMatch } from "../matches";
import { rosterUrl } from "../urls";
import { encodePostback, type Postback } from "./postback";

const C = {
  brand: "#C8102E",
  ink: "#111827",
  muted: "#6B7280",
  faint: "#9CA3AF",
  line: "#E5E7EB",
  yes: "#16A34A",
  wait: "#B45309",
  grey: "#4B5563",
};

type Node = Record<string, unknown>;

// ---- 基本元件 -------------------------------------------------------------

const QUICK_MENU = [
  ["🎯 本週場次", "場次"],
  ["📋 聯賽列表", "聯賽"],
  ["👥 成員介紹", "成員"],
  ["👤 我的資料", "我的資料"],
  ["❓ 說明", "說明"],
] as const;

function quickReply(items: [label: string, text: string][] = QUICK_MENU.map(([l, t]) => [l, t])) {
  return {
    items: items.map(([label, text]) => ({ type: "action", action: { type: "message", label, text } })),
  };
}

function withMenu(message: LineMessage): LineMessage {
  return { ...message, quickReply: quickReply() };
}

export function text(t: string, menu = true): LineMessage {
  const message = { type: "text", text: t };
  return menu ? withMenu(message) : message;
}

function flex(altText: string, contents: Node, menu = true): LineMessage {
  const message = { type: "flex", altText: altText.slice(0, 400), contents };
  return menu ? withMenu(message) : message;
}

function t(value: string, extra: Node = {}): Node {
  return { type: "text", text: value || " ", wrap: true, color: C.ink, size: "sm", ...extra };
}

function row(label: string, value: string): Node {
  return {
    type: "box",
    layout: "baseline",
    spacing: "md",
    contents: [
      t(label, { color: C.muted, size: "sm", flex: 2, wrap: false }),
      t(value, { flex: 5, weight: "bold" }),
    ],
  };
}

function postbackButton(label: string, data: Postback, style: "primary" | "secondary" | "link", color?: string, displayText?: string): Node {
  return {
    type: "button",
    style,
    height: "sm",
    ...(color ? { color } : {}),
    action: { type: "postback", label, data: encodePostback(data), ...(displayText ? { displayText } : {}) },
  };
}

function uriButton(label: string, uri: string, style: "primary" | "secondary" | "link" = "link", color?: string): Node {
  return { type: "button", style, height: "sm", ...(color ? { color } : {}), action: { type: "uri", label, uri } };
}

function header(kicker: string, title: string, color = C.brand): Node {
  return {
    type: "box",
    layout: "vertical",
    backgroundColor: color,
    paddingAll: "16px",
    contents: [
      t(kicker, { color: "#FFFFFFCC", size: "xs", weight: "bold" }),
      t(title, { color: "#FFFFFF", size: "lg", weight: "bold", margin: "xs" }),
    ],
  };
}

function bubble(parts: { header?: Node; body: Node[]; footer?: Node[]; size?: string }): Node {
  return {
    type: "bubble",
    size: parts.size ?? "kilo",
    ...(parts.header ? { header: parts.header } : {}),
    body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: parts.body },
    ...(parts.footer?.length
      ? { footer: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "12px", contents: parts.footer } }
      : {}),
  };
}

function pill(label: string, color: string): Node {
  return {
    type: "box",
    layout: "horizontal",
    contents: [
      {
        type: "box",
        layout: "vertical",
        flex: 0,
        backgroundColor: `${color}1A`,
        cornerRadius: "12px",
        paddingStart: "10px",
        paddingEnd: "10px",
        paddingTop: "3px",
        paddingBottom: "3px",
        contents: [t(label, { color, size: "xs", weight: "bold", wrap: false })],
      },
    ],
  };
}

function separator(): Node {
  return { type: "separator", color: C.line, margin: "md" };
}

function eventLabel(event: Pick<EventSummary, "race_name" | "event_date">): string {
  return `${event.race_name} ${event.event_date.slice(5).replace("-", "/")}`;
}

// ---- 加入與綁定（註冊一律在系統官方帳號「飛鏢聯賽管理員」） ------------------------

/** 已綁定的成員加好友或回來時的歡迎訊息。 */
export function welcome(player: Player, teamName: string, justBound: boolean): LineMessage[] {
  if (justBound) {
    return [
      text(
        `🎉 綁定完成，歡迎加入 ${teamName}，${playerLabel(player)}！\n之後聯賽與比賽通知都會從這裡發送。輸入「聯賽」申請加入想參加的聯賽，或點下方選單。`,
      ),
    ];
  }
  return [text(`歡迎回來，${playerLabel(player)}！\n輸入「場次」可查看本週要回覆的比賽，或點下方選單。`)];
}

/** 還不是本隊已綁定成員的人。registerUrl：飛鏢聯賽管理員的加好友連結。 */
export function notTeamMember(teamName: string, registerUrl: string | null): LineMessage[] {
  return [
    flex(
      `${teamName}：請先在飛鏢聯賽管理員註冊並選擇主隊`,
      bubble({
        header: header(`${teamName}・飛鏢聯賽`, "歡迎 🎯"),
        body: [
          t("已經被本隊核准？", { weight: "bold" }),
          t("系統會自動幫你完成綁定；如果沒有自動完成（例如改過 LINE 名稱），請等本隊管理員在後台幫你綁定，完成後就能使用。", {
            color: C.grey,
            margin: "sm",
          }),
          t("還沒加入本隊？", { weight: "bold", margin: "lg" }),
          t(`1. 加入「飛鏢聯賽管理員」好友，註冊姓名與綽號\n2. 選擇主隊 ${teamName}，送出申請\n3. 本隊核准後，回到這裡就能使用`, {
            color: C.grey,
            margin: "sm",
          }),
          t("每個人只能有一個主隊。", { color: C.muted, size: "xs", margin: "lg" }),
        ],
        footer: registerUrl ? [uriButton("前往飛鏢聯賽管理員", registerUrl, "primary", C.brand)] : [],
      }),
      false,
    ),
  ];
}

/** 姓名、綽號在飛鏢聯賽管理員修改。 */
export function editViaRegister(registerUrl: string | null): LineMessage {
  return registerUrl
    ? flex(
        "姓名、綽號請到飛鏢聯賽管理員修改",
        bubble({
          body: [t("姓名、綽號請到「飛鏢聯賽管理員」修改，修改後這裡會一起更新。", { wrap: true })],
          footer: [uriButton("前往修改", registerUrl, "primary", C.brand)],
        }),
      )
    : text("姓名、綽號請到「飛鏢聯賽管理員」修改，修改後這裡會一起更新。");
}

// ---- 個人資料 -------------------------------------------------------------

export function profile(player: Player, races: RaceForUser[], editUrl: string | null): LineMessage {
  const joined = races.filter((r) => r.member);
  const pending = races.filter((r) => !r.member && r.request_status === "pending");
  return flex(
    `我的資料：${playerLabel(player)}`,
    bubble({
      header: header("我的資料", player.name),
      body: [
        row("姓名", player.name),
        row("綽號", player.nickname || "—"),
        separator(),
        t("已加入的聯賽", { color: C.muted, size: "xs", margin: "md" }),
        t(joined.map((r) => `✅ ${r.name}`).join("\n") || "尚未加入任何聯賽", { weight: "bold" }),
        ...(pending.length
          ? [t("審核中", { color: C.muted, size: "xs", margin: "md" }), t(pending.map((r) => `⏳ ${r.name}`).join("\n"), { color: C.wait })]
          : []),
      ],
      footer: [
        postbackButton("聯賽列表", { a: "races" }, "primary", C.brand, "聯賽"),
        ...(editUrl ? [uriButton("修改姓名／綽號", editUrl, "secondary")] : []),
      ],
    }),
  );
}

// ---- 聯賽 -----------------------------------------------------------------

function raceBubble(race: RaceForUser): Node {
  const status = race.member
    ? pill("✅ 已加入", C.yes)
    : race.request_status === "pending"
      ? pill("⏳ 審核中", C.wait)
      : race.request_status === "rejected"
        ? pill("未通過，可重新申請", C.grey)
        : pill("可申請", C.brand);

  const footer = race.member
    ? [postbackButton("退出聯賽", { a: "leave", r: race.id }, "secondary")]
    : race.request_status === "pending"
      ? [postbackButton("撤回申請", { a: "leave", r: race.id }, "secondary")]
      : [postbackButton("申請加入", { a: "join", r: race.id }, "primary", C.brand, `申請加入 ${race.name}`)];

  return bubble({
    header: header("聯賽", race.name, race.member ? C.ink : C.brand),
    body: [
      status,
      row("比賽日", formatWeekdays(race.weekdays)),
      row("開賽", race.start_time),
      row("截止", race.signup_deadline ?? "開賽前 30 分"),
      row("下一場", race.next_date ? `${formatDate(race.next_date)} vs ${race.next_opponent}` : "尚未排定"),
      row("成員", `${race.member_count} 人`),
      ...(race.note ? [t(`📝 ${race.note}`, { color: C.muted, size: "xs", margin: "md" })] : []),
    ],
    footer,
  });
}

export function raceList(races: RaceForUser[]): LineMessage {
  if (races.length === 0) return text("目前沒有開放的聯賽，請稍後再看看。");
  return flex(`聯賽列表（${races.length}）`, { type: "carousel", contents: races.slice(0, 12).map(raceBubble) });
}

/** notified：申請是否已推播給隊長、副隊長或機器人擁有人。 */
export function joinResult(result: JoinResult, notified = true): LineMessage {
  switch (result.kind) {
    case "requested":
      return text(
        notified
          ? `📨 已送出「${result.race.name}」的加入申請，隊長、副隊長確認後會通知你。`
          : `📨 已送出「${result.race.name}」的加入申請。目前沒有隊長、副隊長收得到通知，請告訴隊伍管理員到主控台審核。`,
      );
    case "already_pending":
      return text(`「${result.race.name}」的申請還在審核中，請耐心等候。`);
    case "already_member":
      return text(`你已經是「${result.race.name}」的成員了 ✅`);
    case "not_found":
      return text("找不到這個聯賽，可能已停止開放。");
  }
}

export function leaveConfirm(raceId: string, raceName: string, member: boolean): LineMessage {
  return flex(
    `確認${member ? "退出" : "撤回"}${raceName}`,
    bubble({
      body: [
        t(member ? `確定要退出「${raceName}」嗎？` : `確定要撤回「${raceName}」的申請嗎？`, { weight: "bold", size: "md" }),
        t(member ? "退出後不會再收到這個聯賽的比賽通知，重新加入需再次審核。" : "撤回後可以隨時重新申請。", {
          color: C.muted,
        }),
      ],
      footer: [
        postbackButton(member ? "確定退出" : "確定撤回", { a: "leave_yes", r: raceId }, "primary", C.brand, member ? "確定退出" : "確定撤回"),
        postbackButton("先不要", { a: "races" }, "secondary", undefined, "聯賽"),
      ],
    }),
  );
}

export function left(raceName: string): LineMessage {
  return text(`已退出／撤回「${raceName}」。`);
}

export function decision(raceName: string, approved: boolean): LineMessage {
  return approved
    ? flex(
        `已核准加入 ${raceName}`,
        bubble({
          header: header("申請結果", "🎉 已核准加入", C.yes),
          body: [t(`你已成為「${raceName}」的成員。`, { weight: "bold" }), t("比賽當天會收到通知，請記得回覆是否參加。", { color: C.muted })],
        }),
      )
    : text(`很抱歉，「${raceName}」的加入申請未通過。如有疑問請洽隊長。`);
}

// ---- 比賽通知與回覆 -------------------------------------------------------

function eventBubble(event: EventSummary, current: "yes" | "no" | null | undefined, kicker: string): Node {
  const statusLine =
    current === undefined
      ? []
      : [
          separator(),
          pill(
            current === "yes" ? "你的回覆：參加" : current === "no" ? "你的回覆：不參加" : "你還沒回覆",
            current === "yes" ? C.yes : current === "no" ? C.grey : C.wait,
          ),
        ];
  return bubble({
    size: "mega",
    header: header(kicker, event.race_name),
    body: [
      row("日期", formatDate(event.event_date)),
      row("開賽", event.start_time),
      row("截止", formatInstant(event.deadline_at)),
      ...(event.opponent ? [row("對戰", versus(event)), row("地點", venueText(event))] : []),
      ...(event.note ? [t(`📝 ${event.note}`, { color: C.muted, size: "xs", margin: "md" })] : []),
      ...statusLine,
    ],
    footer: [
      {
        type: "box",
        layout: "horizontal",
        spacing: "sm",
        contents: [
          postbackButton("參加", { a: "rsvp", e: event.id, s: "yes" }, "primary", C.yes, `參加 ${eventLabel(event)}`),
          postbackButton("不參加", { a: "rsvp", e: event.id, s: "no" }, "secondary", undefined, `不參加 ${eventLabel(event)}`),
        ],
      },
      uriButton("查看目前參加名單", rosterUrl(event.roster_token)),
    ],
  });
}

/** 比賽當天推播的通知。 */
export function eventNotice(event: EventSummary): LineMessage {
  return flex(
    `🎯 ${event.race_name} ${formatDate(event.event_date)} ${event.start_time}，請在 ${formatInstant(event.deadline_at)} 前回覆是否參加`,
    eventBubble(event, undefined, "今日比賽・請回覆是否參加"),
  );
}

/** 提醒尚未回覆的成員。 */
export function eventReminder(event: EventSummary): LineMessage {
  return flex(
    `⏰ 提醒：${event.race_name} 請在 ${formatInstant(event.deadline_at)} 前回覆是否參加`,
    eventBubble(event, null, "提醒・你還沒回覆"),
  );
}

export function openEvents(events: OpenEventForPlayer[]): LineMessage {
  if (events.length === 0) return text("目前沒有需要回覆的比賽。比賽當天會收到通知 🎯");
  return flex(`待回覆的比賽（${events.length}）`, {
    type: "carousel",
    contents: events.slice(0, 12).map((e) => eventBubble(e, e.status, "登記中")),
  });
}

export function rsvpOk(event: EventSummary, status: "yes" | "no", counts: Counts): LineMessage {
  const yes = status === "yes";
  return flex(
    `已登記${yes ? "參加" : "不參加"}：${eventLabel(event)}`,
    bubble({
      body: [
        pill(yes ? "✅ 已登記參加" : "已登記不參加", yes ? C.yes : C.grey),
        t(event.race_name, { weight: "bold", size: "md", margin: "md" }),
        t(`${formatDate(event.event_date)} ${event.start_time}`, { color: C.muted }),
        separator(),
        {
          type: "box",
          layout: "horizontal",
          margin: "md",
          contents: [
            stat("參加", counts.yes, C.yes),
            stat("不參加", counts.no, C.grey),
            stat("未回覆", counts.pending, C.wait),
          ],
        },
        t(`截止前（${formatInstant(event.deadline_at)}）都可以更改。`, { color: C.faint, size: "xs", margin: "md" }),
      ],
      footer: [
        postbackButton(
          yes ? "改為不參加" : "改為參加",
          { a: "rsvp", e: event.id, s: yes ? "no" : "yes" },
          "secondary",
          undefined,
          `${yes ? "不參加" : "參加"} ${eventLabel(event)}`,
        ),
        uriButton("查看參加名單", rosterUrl(event.roster_token)),
      ],
    }),
  );
}

function stat(label: string, value: number, color: string): Node {
  return {
    type: "box",
    layout: "vertical",
    contents: [
      t(String(value), { size: "xl", weight: "bold", color, align: "center" }),
      t(label, { size: "xs", color: C.muted, align: "center" }),
    ],
  };
}

/** 截止後按下按鈕（或直接呼叫 API）時的回覆。 */
export function expired(event: EventSummary, status: "yes" | "no"): LineMessage {
  return flex(
    `⏰ 已過期：${expiredText(event, status)}`,
    bubble({
      header: header("已過期", status === "yes" ? "⏰ 當天賽事加入失敗" : "⏰ 登記已截止", C.grey),
      body: [
        t(event.race_name, { weight: "bold", size: "md" }),
        t(`${formatDate(event.event_date)} ${event.start_time}`, { color: C.muted }),
        separator(),
        t(expiredText(event, status), { margin: "md" }),
        t("這則通知的按鈕已失效，名單已封存。", { color: C.faint, size: "xs", margin: "md" }),
      ],
      footer: [uriButton("查看最終名單", rosterUrl(event.roster_token), "secondary")],
    }),
  );
}

export function notMember(event: EventSummary): LineMessage {
  return text(`你目前不是「${event.race_name}」的成員，無法回覆這場比賽。可在「聯賽」申請加入。`);
}

export function eventNotFound(): LineMessage {
  return text("找不到這場比賽，可能已被取消（例如改為輪空日）。");
}

// ---- 成員介紹 -------------------------------------------------------------
// 只顯示姓名、綽號、備註、聯賽與出賽紀錄。LINE ID 與 LINE 名稱一律不對外。

const AVATAR_COLORS = ["#C8102E", "#0F766E", "#7C3AED", "#B45309", "#1D4ED8", "#BE185D", "#15803D", "#334155", "#0E7490", "#9333EA"];

function avatar(name: string, size: "sm" | "md" = "sm"): Node {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  const px = size === "sm" ? "36px" : "52px";
  return {
    type: "box",
    layout: "vertical",
    flex: 0,
    width: px,
    height: px,
    cornerRadius: "100px",
    backgroundColor: AVATAR_COLORS[h % AVATAR_COLORS.length],
    justifyContent: "center",
    contents: [t([...name.trim()][0] ?? "?", { color: "#FFFFFF", weight: "bold", align: "center", size: size === "sm" ? "md" : "xl", wrap: false })],
  };
}

function shortDate(date: string): string {
  return formatDate(date).slice(5);
}

export const MEMBERS_PER_PAGE = 6;

function memberRow(m: MemberSummary): Node {
  const meta = [m.leagues.join("・") || "未加入聯賽", `出賽 ${m.attended} 場`, ...(m.level ? [`等級 ${m.level}`] : [])].join("　");
  return {
    type: "box",
    layout: "horizontal",
    spacing: "md",
    paddingTop: "10px",
    paddingBottom: "10px",
    action: { type: "postback", label: m.name.slice(0, 20), data: encodePostback({ a: "member", p: m.id }), displayText: `成員：${m.name}` },
    contents: [
      avatar(m.name),
      {
        type: "box",
        layout: "vertical",
        flex: 1,
        contents: [
          t(m.nickname ? `${m.name}（${m.nickname}）` : m.name, { weight: "bold", wrap: false }),
          ...(m.note ? [t(m.note, { color: C.grey, size: "xs" })] : []),
          t(meta, { color: C.faint, size: "xxs" }),
        ],
      },
      t("›", { flex: 0, color: C.faint, size: "lg", wrap: false }),
    ],
  };
}

export type DirectoryOptions = {
  teamName: string;
  /** false 表示正在看其他隊伍：只有成員資料，沒有出賽名單。 */
  own: boolean;
  otherTeams: { id: string; name: string }[];
};

function teamsBubble(teams: { id: string; name: string }[]): Node {
  return bubble({
    size: "mega",
    header: header("其他隊伍", "🏟️ 看看其他隊伍的成員", C.grey),
    body: [
      t("只顯示成員資料（姓名、綽號、備註），不包含出賽名單。", { color: C.muted, size: "xs" }),
      ...teams.slice(0, 8).map((team) =>
        postbackButton(team.name.slice(0, 20), { a: "team", t: team.id }, "secondary", undefined, `隊伍：${team.name}`),
      ),
    ],
  });
}

/** 成員名冊：每頁 6 位，最多 11 頁（最後一頁留給其他隊伍）。點一位看詳細。 */
export function memberDirectory(members: MemberSummary[], opts: DirectoryOptions): LineMessage {
  const others = opts.own && opts.otherTeams.length > 0 ? [teamsBubble(opts.otherTeams)] : [];
  const kicker = opts.own ? "成員介紹" : `${opts.teamName}・成員介紹`;
  const pages: MemberSummary[][] = [];
  for (let i = 0; i < members.length && pages.length < 11; i += MEMBERS_PER_PAGE) pages.push(members.slice(i, i + MEMBERS_PER_PAGE));
  const bubbles = pages.map((page, i) =>
    bubble({
      size: "mega",
      header: header(`${kicker} ${i + 1}/${pages.length}`, `👥 共 ${members.length} 位選手`, opts.own ? C.brand : C.grey),
      body: page.flatMap((m, j) => (j === 0 ? [memberRow(m)] : [{ type: "separator", color: C.line }, memberRow(m)])),
      footer: opts.own ? undefined : [postbackButton("回本隊成員", { a: "members" }, "secondary", undefined, "成員")],
    }),
  );
  const all = [...bubbles, ...others];
  if (all.length === 0) return text(opts.own ? "目前還沒有成員。" : `${opts.teamName} 目前還沒有成員。`);
  return flex(`${kicker}（共 ${members.length} 位）`, all.length === 1 ? all[0] : { type: "carousel", contents: all });
}

/** own = false（其他隊伍的成員）時不顯示任何場次清單。 */
export function memberCard(m: MemberDetail, own: boolean): LineMessage {
  const eventLine = (e: { race: string; event_date: string; start_time: string }) =>
    ({
      type: "box",
      layout: "baseline",
      spacing: "md",
      contents: [
        t(shortDate(e.event_date), { color: C.muted, size: "xs", flex: 3, wrap: false }),
        t(e.race, { size: "xs", flex: 5 }),
      ],
    }) as Node;

  return flex(
    `成員介紹：${m.name}`,
    bubble({
      size: "mega",
      body: [
        {
          type: "box",
          layout: "horizontal",
          spacing: "lg",
          contents: [
            avatar(m.name, "md"),
            {
              type: "box",
              layout: "vertical",
              flex: 1,
              justifyContent: "center",
              contents: [
                t(m.name, { weight: "bold", size: "lg" }),
                t(m.nickname ? `綽號：${m.nickname}` : "未填綽號", { color: C.muted, size: "xs" }),
                ...(m.level ? [t(`等級：${m.level}`, { color: C.muted, size: "xs" })] : []),
              ],
            },
          ],
        },
        ...(m.note ? [{ type: "box", layout: "vertical", backgroundColor: "#F3F4F6", cornerRadius: "8px", paddingAll: "10px", margin: "lg", contents: [t(`📝 ${m.note}`, { color: C.grey })] }] : []),
        separator(),
        {
          type: "box",
          layout: "horizontal",
          margin: "md",
          contents: [
            stat("出賽場次", m.attended, C.yes),
            stat("所屬聯賽", m.leagues.length, C.brand),
          ],
        },
        t("所屬聯賽", { color: C.muted, size: "xs", margin: "lg" }),
        t(m.leagues.join("、") || "未加入聯賽", { weight: "bold" }),
        ...(own && m.upcoming.length
          ? [t("已報名", { color: C.muted, size: "xs", margin: "lg" }), ...m.upcoming.map(eventLine)]
          : []),
        ...(own
          ? [
              t(m.events.length ? `參加過的場次（最近 ${m.events.length} 場）` : "參加過的場次", { color: C.muted, size: "xs", margin: "lg" }),
              ...(m.events.length ? m.events.map(eventLine) : [t("還沒有出賽紀錄", { color: C.faint, size: "xs" })]),
            ]
          : [t(`${m.team_name} 的成員`, { color: C.faint, size: "xs", margin: "lg" })]),
      ],
      footer: [
        own
          ? postbackButton("回成員列表", { a: "members" }, "secondary", undefined, "成員")
          : postbackButton(`回 ${m.team_name}`.slice(0, 20), { a: "team", t: m.team_id }, "secondary", undefined, `隊伍：${m.team_name}`),
      ],
    }),
  );
}

// ---- 其他 -----------------------------------------------------------------

export function help(teamName: string): LineMessage {
  return text(
    [
      `🎯 ${teamName} 飛鏢排賽助理`,
      "",
      "可以輸入以下指令，或點下方選單：",
      "・場次：查看待回覆的比賽",
      "・聯賽：查看所有聯賽、申請加入",
      "・成員：成員介紹與出賽紀錄",
      "・我的資料：查看已加入的聯賽",
      "・修改姓名、綽號：請到「飛鏢聯賽管理員」",
      "",
      "比賽當天會收到通知，直接按「參加／不參加」即可，截止前都能更改。",
    ].join("\n"),
  );
}

export function testMessage(teamName: string): LineMessage {
  return text(`✅ ${teamName} 排賽系統測試訊息：你可以正常收到 Bot 通知。`);
}

/** 給系統官方帳號共用的版面元件。 */
export const kit = { C, quickReply, flex, t, row, postbackButton, uriButton, header, bubble, pill, separator };

// ---- 出賽安排 -------------------------------------------------------------

export type LineupNotice = {
  raceName: string;
  date: string;
  startTime: string;
  note: string;
  /** 收件者自己被排到的項目。 */
  mine: string[];
  match: EventMatch;
  lineup: { item: string; players: string[] }[];
};

/** 隊伍管理員排好當天出賽人員後傳給上場的隊友。 */
export function lineupNotice(n: LineupNotice): LineMessage {
  const items = n.lineup.map(({ item, players }) => {
    const isMine = n.mine.includes(item);
    return {
      type: "box",
      layout: "horizontal",
      margin: "md",
      contents: [
        t(`${isMine ? "⭐ " : ""}${item}`, { flex: 4, weight: isMine ? "bold" : "regular", color: isMine ? C.brand : C.ink }),
        t(players.length ? players.join("、") : "—", { flex: 5, color: players.length ? C.ink : C.faint, align: "end" }),
      ],
    };
  });
  return flex(
    `📋 ${n.raceName} ${n.date} 出賽安排：你負責 ${n.mine.join("、") || "—"}`,
    bubble({
      size: "mega",
      header: header("出賽安排", n.raceName),
      body: [
        t(`${n.date} ${n.startTime} 開賽`, { color: C.muted }),
        ...(n.match.opponent ? [t(versus(n.match), { weight: "bold" }), t(`📍 ${venueText(n.match)}`, { color: C.muted, size: "xs" })] : []),
        ...(n.note ? [t(`📝 ${n.note}`, { color: C.muted, size: "xs" })] : []),
        pill(`你的項目：${n.mine.join("、") || "—"}`, C.brand),
        separator(),
        ...items,
      ],
    }),
  );
}
