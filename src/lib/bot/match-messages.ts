// 給隊長、副隊長的訊息：入隊申請、聯賽申請、開賽通知、雙方排賽、戰績確認。
import type { Application, ApplicationStatus } from "../accounts";
import { formatDate, formatInstant, formatWeekdays } from "../dates";
import { playerLabel } from "../db";
import type { LineMessage } from "../line";
import type { RequestInfo, RequestStatus } from "../memberships";
import { legScore, summarizeAwards, teamName, venueText, type Match, type MatchGame, type MatchDetail } from "../matches";
import { kit, text } from "./messages";

const { C, flex, t, row, postbackButton, uriButton, header, bubble, pill, separator } = kit;

// ---- 入隊申請 -----------------------------------------------------------------

export function applicationRequest(
  app: Application,
  applicant: { name: string; nickname: string; line_display_name: string },
): LineMessage {
  return flex(
    `📥 新隊員申請：${playerLabel(applicant)} 想加入 ${app.team_name}`,
    bubble({
      header: header("入隊申請・請確認", app.team_name),
      body: [
        row("姓名", applicant.name),
        row("綽號", applicant.nickname || "—"),
        row("LINE", applicant.line_display_name || "—"),
        row("申請", formatInstant(app.requested_at)),
        t("收到這則通知的人其中一位回覆即可，結果會由飛鏢聯賽管理員通知對方。", { color: C.muted, size: "xs", margin: "md" }),
      ],
      footer: [
        postbackButton("核准加入", { a: "app_decide", i: app.id, s: "yes" }, "primary", C.yes, `核准 ${applicant.name}`),
        postbackButton("婉拒", { a: "app_decide", i: app.id, s: "no" }, "secondary", undefined, `婉拒 ${applicant.name}`),
      ],
    }),
  );
}

export function applicationDecided(name: string, approved: boolean, note: string): LineMessage {
  return text(`${approved ? "✅ 已核准" : "已婉拒"} ${name} 的入隊申請。\n${note}`);
}

const STATUS: Record<ApplicationStatus, string> = {
  pending: "待確認",
  approved: "已核准",
  rejected: "已婉拒",
  cancelled: "對方已撤回",
  removed: "已移出隊伍",
};

export function applicationAlready(name: string, status: ApplicationStatus, by: string): LineMessage {
  return text(`${name} 的申請已處理過：${STATUS[status]}${by ? `（${by}）` : ""}。`);
}

export function officerOnly(): LineMessage {
  return text("只有收到這筆入隊申請通知的人（隊長、副隊長、機器人擁有人）可以審核。");
}

// ---- 聯賽申請 -----------------------------------------------------------------

export function joinRequest(raceId: string, playerId: string, info: RequestInfo): LineMessage {
  const label = playerLabel(info);
  return flex(
    `📥 聯賽申請：${label} 想加入 ${info.race_name}`,
    bubble({
      header: header("聯賽申請・請確認", info.race_name),
      body: [
        row("聯賽", info.race_name),
        row("姓名", info.name),
        row("綽號", info.nickname || "—"),
        row("LINE", info.line_display_name || "—"),
        row("申請", formatInstant(info.requested_at)),
        t("收到這則通知的人其中一位回覆即可，結果會由本隊官方帳號通知對方。", { color: C.muted, size: "xs", margin: "md" }),
      ],
      footer: [
        postbackButton("核准加入", { a: "join_decide", r: raceId, p: playerId, s: "yes" }, "primary", C.yes, `核准 ${info.name} 加入 ${info.race_name}`),
        postbackButton("婉拒", { a: "join_decide", r: raceId, p: playerId, s: "no" }, "secondary", undefined, `婉拒 ${info.name} 加入 ${info.race_name}`),
      ],
    }),
  );
}

export function joinDecided(name: string, raceName: string, approved: boolean, note: string): LineMessage {
  return text(`${approved ? "✅ 已核准" : "已婉拒"} ${name} 加入「${raceName}」。\n${note}`);
}

const JOIN_STATUS: Record<RequestStatus, string> = { pending: "待確認", approved: "已核准", rejected: "已婉拒" };

export function joinAlready(name: string, raceName: string, status: RequestStatus, by: string): LineMessage {
  return text(`${name} 加入「${raceName}」的申請已處理過：${JOIN_STATUS[status]}${by ? `（${by}）` : ""}。`);
}

export function joinOfficerOnly(): LineMessage {
  return text("只有收到這筆聯賽申請通知的人（隊長、副隊長、機器人擁有人）可以審核。");
}

// ---- 賽事 -------------------------------------------------------------------

function matchRows(match: Match) {
  return [
    t(`${match.home_name}（主） vs ${match.away_name}（客）`, { weight: "bold", size: "md" }),
    row("日期", `${formatDate(match.match_date)} ${match.start_time}`),
    row("地點", venueText(match)),
  ];
}

function names(game: MatchGame, teamId: string): string {
  return game.players.filter((p) => p.team_id === teamId).map((p) => p.label).join("、") || "未排";
}

/** 兩隊都送出排賽後，把雙方的安排傳給兩隊隊長、副隊長。 */
export function lineupsExchanged(match: Match, detail: MatchDetail, url: string): LineMessage {
  return flex(
    `📋 ${match.league_name} 第 ${match.round_no} 輪：${match.home_name} vs ${match.away_name} 雙方排賽`,
    bubble({
      size: "mega",
      header: header(`${match.league_name}・第 ${match.round_no} 輪`, "雙方排賽"),
      body: [
        ...matchRows(match),
        ...detail.games.flatMap((game) => [
          separator(),
          t(game.name, { weight: "bold", margin: "md" }),
          row(match.home_name, names(game, match.home_team_id)),
          row(match.away_name, names(game, match.away_team_id)),
        ]),
        t("勝敗場由一位隊長登記即可（預設主隊，可在頁面改由客隊登記），全部填完按「送出戰績」；Award 由雙方各自登記自己的隊員。", {
          color: C.muted,
          size: "xs",
          margin: "lg",
        }),
      ],
      footer: [uriButton("開啟當日賽事", url, "primary", C.brand)],
    }),
  );
}

/** 隊長送出戰績後，請雙方隊長檢視明細並確認。changed：確認後又有變更。 */
export function resultUploaded(match: Match, detail: MatchDetail, url: string, changed: boolean): LineMessage {
  return flex(
    `${changed ? "⚠️ 戰績有變更，請重新確認" : "🏁 戰績已上傳，請確認"}：${match.home_name} ${match.home_wins}：${match.away_wins} ${match.away_name}`,
    bubble({
      size: "mega",
      header: header(
        changed ? "戰績有變更・請重新確認" : "當日賽事結果・請隊長確認",
        `${match.home_wins}：${match.away_wins}`,
        changed ? C.wait : C.brand,
      ),
      body: [
        ...matchRows(match),
        ...detail.games.flatMap((game) => [
          separator(),
          t(game.name, { weight: "bold", margin: "md" }),
          pill(`勝：${teamName(match, game.winner_team_id)}${legScore(match, game) ? `（${legScore(match, game)}）` : ""}`, C.yes),
          ...(game.legs.length > 1
            ? [t(game.legs.filter((l) => l.state === "done").map((l) => `${l.label} ${l.name}：${teamName(match, l.winner_team_id)}`).join("、"), { size: "xs", color: C.grey })]
            : []),
          ...[match.home_team_id, match.away_team_id].flatMap((id) =>
            summarizeAwards(game.awards, id).map((a) => t(`${a.label}：${a.awards}`, { size: "xs", color: C.grey })),
          ),
        ]),
        t("雙方都同意後會列入歷史賽事，之後不能再修改；如有疑問請洽系統管理員。", { color: C.muted, size: "xs", margin: "lg" }),
      ],
      footer: [uriButton("檢視並確認", url, "primary", C.brand)],
    }),
  );
}

// ---- 開賽通知 -----------------------------------------------------------------

export type LeagueStartedInfo = {
  leagueName: string;
  teamName: string;
  format: string;
  firstDate: string;
  lastDate: string;
  rounds: number;
  weekdays: number[];
  startTime: string;
  notifyTime: string;
  deadline: string;
  handicap: boolean;
  teamCount: number;
  firstMatch: {
    date: string;
    roundNo: number;
    home: boolean;
    opponent: string;
    venue: { venue_name: string | null; venue_address: string | null };
  } | null;
};

/** 系統管理員開賽後通知各隊隊長。不列比賽項目，只放賽期、時間與本隊第一場。 */
export function leagueStarted(info: LeagueStartedInfo): LineMessage {
  const days = info.weekdays.length === 7 ? "每天" : formatWeekdays(info.weekdays);
  const first = info.firstMatch;
  return flex(
    `🎯 ${info.leagueName} 已開賽${first ? `：${info.teamName} 第一場 ${formatDate(first.date)} vs ${first.opponent}` : ""}`,
    bubble({
      size: "mega",
      header: header(`${info.teamName}・聯賽開賽`, info.leagueName),
      body: [
        row("賽制", `${info.format}・${info.teamCount} 隊・${info.rounds} 輪`),
        row("賽期", `${formatDate(info.firstDate)} ～ ${formatDate(info.lastDate)}`),
        row("比賽日", `${days} ${info.startTime} 開賽`),
        row("登記", `當天 ${info.notifyTime} 開始，${info.deadline} 截止`),
        row("讓分", info.handicap ? "啟用" : "不啟用"),
        separator(),
        t("本隊第一場", { weight: "bold", margin: "md" }),
        ...(first
          ? [
              row("日期", `${formatDate(first.date)}・第 ${first.roundNo} 輪`),
              row("對手", `${first.opponent}（本隊${first.home ? "主場" : "客場"}）`),
              row("地點", venueText(first.venue)),
            ]
          : [t("本隊在這個聯賽沒有排到賽事。", { color: C.muted })]),
        t("比賽當天會在登記開始時通知已綁定 LINE 的隊員；完整賽程請到隊伍後台查看。", { color: C.muted, size: "xs", margin: "lg" }),
      ],
    }),
  );
}
