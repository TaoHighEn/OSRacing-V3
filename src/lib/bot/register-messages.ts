// 系統官方帳號（玩家註冊、系統管理員通知）的訊息。
import type { Account, Application, ApplyResult, TeamChoice } from "../accounts";
import { formatInstant } from "../dates";
import { playerLabel } from "../db";
import type { LineMessage } from "../line";
import { kit } from "./messages";

const { C, quickReply, flex, t, row, postbackButton, uriButton, header, bubble, pill } = kit;

const MENU: [string, string][] = [
  ["🏠 選擇主隊", "隊伍"],
  ["📌 我的狀態", "我的狀態"],
  ["✏️ 修改資料", "修改資料"],
  ["❓ 說明", "說明"],
];

function menu(message: LineMessage): LineMessage {
  return { ...message, quickReply: quickReply(MENU) };
}

export function text(value: string, withMenu = true): LineMessage {
  const message = { type: "text", text: value };
  return withMenu ? menu(message) : message;
}

export function welcome(account: Account | null): LineMessage[] {
  if (account) return [text(`歡迎回來，${playerLabel(account)}！按「我的狀態」查看主隊申請進度。`)];
  return [
    flex(
      "歡迎！請先註冊姓名與綽號",
      bubble({
        header: header("飛鏢聯賽排賽系統", "歡迎 🎯"),
        body: [
          t("這裡是玩家註冊與選擇主隊的地方。"),
          t("流程：", { margin: "md", weight: "bold" }),
          t("1. 註冊姓名與綽號\n2. 從隊伍清單選一隊送出申請\n3. 等主隊確認\n4. 加入主隊的官方帳號好友（自動綁定），之後比賽通知都從主隊發送", {
            color: C.grey,
          }),
          t("每個人只能有一個主隊；加入後要被主隊移出，才能改加入其他隊伍。", { color: C.muted, size: "xs", margin: "lg" }),
        ],
        footer: [postbackButton("開始註冊", { a: "register" }, "primary", C.brand, "註冊")],
      }),
      false,
    ),
  ];
}

export function askName(current?: string): LineMessage {
  return {
    type: "text",
    text: "📝 註冊（1/2）\n請輸入你的姓名：",
    quickReply: quickReply([...(current ? [[current, current] as [string, string]] : []), ["取消", "取消"]]),
  };
}

export function askNickname(name: string, current?: string): LineMessage {
  return {
    type: "text",
    text: `📝 註冊（2/2）\n${name}，你好！請輸入你的綽號（名單上會顯示），沒有可按「略過」：`,
    quickReply: quickReply([["略過", "略過"], ...(current ? [[current, current] as [string, string]] : []), ["取消", "取消"]]),
  };
}

export function registered(account: Account, created: boolean, hasTeam: boolean): LineMessage {
  return flex(
    created ? "註冊完成" : "資料已更新",
    bubble({
      header: header(created ? "註冊完成" : "資料已更新", `${created ? "🎉" : "✅"} ${account.name}`, C.yes),
      body: [
        row("姓名", account.name),
        row("綽號", account.nickname || "—"),
        t(hasTeam ? "已加入主隊的話，隊上的名稱也一起更新了。" : "下一步：選擇你的主隊並送出申請。", { color: C.muted, size: "xs", margin: "lg" }),
      ],
      footer: hasTeam ? [] : [postbackButton("選擇主隊", { a: "teams" }, "primary", C.brand, "隊伍")],
    }),
  );
}

export function needRegister(): LineMessage[] {
  return [
    flex(
      "請先完成註冊",
      bubble({
        body: [t("你還沒有註冊 🙋", { weight: "bold", size: "md" }), t("註冊姓名與綽號後才能選擇主隊。", { color: C.muted })],
        footer: [postbackButton("開始註冊", { a: "register" }, "primary", C.brand, "註冊")],
      }),
      false,
    ),
  ];
}

export function cancelled(): LineMessage {
  return text("已取消。");
}

/** 隊伍清單：每隊一張卡片，只能選一隊。 */
export function teamList(teams: TeamChoice[]): LineMessage {
  if (teams.length === 0) return text("目前還沒有任何隊伍。");
  const cards = teams.slice(0, 12).map((team) =>
    bubble({
      size: "micro",
      body: [
        t(team.name, { weight: "bold", size: "md" }),
        t(`${team.members} 位隊員`, { color: C.muted, size: "xs" }),
      ],
      footer: [postbackButton("申請加入", { a: "apply", t: team.id }, "primary", C.brand, `申請加入 ${team.name}`)],
    }),
  );
  return flex(`選擇主隊（共 ${teams.length} 隊）`, { type: "carousel", contents: cards });
}

const STATUS_LABEL: Record<Application["status"], [string, string]> = {
  pending: ["等待主隊確認", C.wait],
  approved: ["已加入", C.yes],
  rejected: ["主隊婉拒", C.grey],
  cancelled: ["已撤回", C.grey],
  removed: ["已移出隊伍", C.grey],
};

/** 加入主隊官方帳號的按鈕。 */
function teamFriendButton(teamBasicId: string) {
  return uriButton("加入主隊官方帳號", `https://line.me/R/ti/p/${encodeURIComponent(teamBasicId)}`, "primary", C.brand);
}

const BIND_NOTE = "加入好友後系統會自動完成綁定；如果沒有自動完成（例如改過 LINE 名稱），主隊管理員會在後台幫你綁定。";

/** 主隊核准後由這裡推播：附上主隊官方帳號的加好友按鈕。 */
export function approvedInvite(teamName: string, teamBasicId: string | null, bound: boolean): LineMessage {
  const body = [t(`🎉 ${teamName} 已核准你加入！`, { weight: "bold", size: "md" })];
  const footer = [];
  if (bound) {
    body.push(t("你已經是主隊官方帳號的好友，已自動完成綁定。之後聯賽與比賽通知都會從主隊官方帳號發送。", { color: C.muted, margin: "md" }));
  } else {
    body.push(t("最後一步：加入主隊的官方帳號好友，之後聯賽與比賽通知都會從那裡發送。", { margin: "md" }));
    body.push(t(BIND_NOTE, { color: C.muted, size: "xs", margin: "md" }));
    if (teamBasicId) footer.push(teamFriendButton(teamBasicId));
    else body.push(t("主隊的官方帳號還沒設定好，請向主隊索取官方帳號連結。", { color: C.muted, size: "xs", margin: "md" }));
  }
  return flex(`${teamName} 已核准你加入`, bubble({ header: header("入隊核准", teamName, C.yes), body, footer }));
}

/** 我的狀態。已核准但尚未綁定時附上主隊官方帳號的加好友按鈕。 */
export function status(app: Application | null, teamBasicId: string | null): LineMessage {
  if (!app) {
    return flex(
      "還沒有選擇主隊",
      bubble({
        body: [t("你還沒有主隊", { weight: "bold", size: "md" }), t("從隊伍清單選一隊送出申請。", { color: C.muted })],
        footer: [postbackButton("選擇主隊", { a: "teams" }, "primary", C.brand, "隊伍")],
      }),
    );
  }
  const [label, color] = STATUS_LABEL[app.status];
  const body = [t(app.team_name, { weight: "bold", size: "lg" }), pill(label, color)];
  const footer = [];

  if (app.status === "pending") {
    body.push(t(`申請時間：${formatInstant(app.requested_at)}\n主隊確認後，這裡會通知你，並附上主隊官方帳號。`, { color: C.muted, size: "xs", margin: "lg" }));
    footer.push(postbackButton("撤回申請", { a: "cancel_apply" }, "secondary", undefined, "撤回申請"));
  } else if (app.status === "approved" && app.team_disabled) {
    body.push(t("這個隊伍目前已停用，不會發送比賽通知。你可以等隊伍恢復，或改申請其他隊伍（送出申請後會離開這一隊）。", { color: C.muted, size: "xs", margin: "lg" }));
    footer.push(postbackButton("選擇主隊", { a: "teams" }, "primary", C.brand, "隊伍"));
  } else if (app.status === "approved" && !app.bound) {
    body.push(
      t("最後一步：加入主隊的官方帳號好友，之後比賽通知都會從主隊發送。", { margin: "lg" }),
      t(BIND_NOTE, { color: C.muted, size: "xs", margin: "md" }),
    );
    if (teamBasicId) footer.push(teamFriendButton(teamBasicId));
    else body.push(t("主隊的官方帳號還沒設定好，請向主隊索取官方帳號連結。", { color: C.muted, size: "xs", margin: "md" }));
  } else if (app.status === "approved") {
    body.push(t("已完成綁定，比賽通知會從主隊的官方帳號發送。要改加入其他隊伍，需要先被主隊移出。", { color: C.muted, size: "xs", margin: "lg" }));
  } else {
    body.push(t("可以重新選擇主隊。", { color: C.muted, size: "xs", margin: "lg" }));
    footer.push(postbackButton("選擇主隊", { a: "teams" }, "primary", C.brand, "隊伍"));
  }
  return flex(`主隊：${app.team_name}（${label}）`, bubble({ header: header("我的主隊", app.team_name, color), body, footer }));
}

export function rejectedNotice(teamName: string): LineMessage {
  return flex(
    `「${teamName}」婉拒了你的入隊申請`,
    bubble({
      header: header("入隊申請結果", teamName, C.grey),
      body: [t("主隊婉拒了你的入隊申請。", { weight: "bold" }), t("可以重新選擇其他主隊。", { color: C.muted })],
      footer: [postbackButton("選擇主隊", { a: "teams" }, "primary", C.brand, "隊伍")],
    }),
  );
}

export function applyResult(result: ApplyResult): LineMessage {
  switch (result.kind) {
    case "applied":
      return text(`📨 已送出申請：${result.application.team_name}\n主隊確認後會在這裡通知你，並附上主隊官方帳號。等待期間可以撤回申請。`);
    case "has_active":
      return result.application.status === "approved"
        ? text(`你已經是「${result.application.team_name}」的隊員，每個人只能有一個主隊。要改加入其他隊伍，需要先被主隊移出。`)
        : text(`你已經申請了「${result.application.team_name}」，正在等待主隊確認。要改申請別隊，請先按「我的狀態」撤回申請。`);
    case "team_not_found":
      return text("找不到這個隊伍。");
  }
}

export function cancelConfirm(teamName: string): LineMessage {
  return flex(
    `確定撤回「${teamName}」的申請？`,
    bubble({
      body: [t(`確定撤回「${teamName}」的入隊申請嗎？`, { weight: "bold" })],
      footer: [
        postbackButton("確定撤回", { a: "cancel_yes" }, "primary", C.brand, "確定撤回"),
        postbackButton("不用了", { a: "status" }, "secondary", undefined, "我的狀態"),
      ],
    }),
  );
}

export function cancelDone(teamName: string | null): LineMessage {
  return text(teamName ? `已撤回「${teamName}」的申請，可以重新選擇主隊。` : "目前沒有待確認的申請。");
}

export function help(): LineMessage {
  return text(
    [
      "🎯 飛鏢聯賽・玩家註冊",
      "",
      "・隊伍：查看隊伍清單、選擇主隊",
      "・我的狀態：申請進度、主隊官方帳號",
      "・修改資料：修改姓名、綽號",
      "",
      "每個人只能有一個主隊。主隊確認後，加入主隊的官方帳號好友（系統自動綁定），之後聯賽、比賽通知都在主隊的官方帳號進行。",
    ].join("\n"),
  );
}

// ---- 系統管理員 -----------------------------------------------------------------

export function adminText(value: string): LineMessage {
  return { type: "text", text: value, quickReply: quickReply([["📥 待確認申請", "待確認申請"], ["🏠 隊伍狀況", "隊伍狀況"], ...MENU]) };
}

export function adminNewApplication(
  name: string,
  teamName: string,
  pendingForTeam: number,
  push: { sent: string[]; failed: string[] },
): LineMessage {
  const officers = push.sent.length ? `已請 ${push.sent.join("、")} 確認。` : `⚠️ 隊長沒有收到 LINE（${push.failed.join("、")}），需由該隊在主控台確認。`;
  return adminText(`📥 新的入隊申請\n${name} 申請加入「${teamName}」\n${officers}\n${teamName} 目前有 ${pendingForTeam} 筆待確認。`);
}

/** 隊長／副隊長回覆後，回報給系統管理員的結果。 */
export function adminDecision(name: string, teamName: string, approved: boolean, by: string): LineMessage {
  return adminText(`${approved ? "✅ 入隊核准" : "❌ 入隊婉拒"}\n${name} → 「${teamName}」\n由 ${by} 決定，已通知申請人。`);
}
