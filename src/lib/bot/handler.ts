import { autoBindFriend, recordFriend } from "../accounts";
import { decideAndNotify, findApplicationReviewer } from "../application-flow";
import { sql } from "../db";
import { LINEUP_LOCKED_TEXT } from "../entries";
import type { LineMessage } from "../line";
import { fetchProfile } from "../line";
import { announceJoinRequest, decideJoinAndNotify, findJoinReviewer } from "../join-flow";
import { getMember, listMembers } from "../members";

import { leaveRace, listRacesForPlayer, requestJoin } from "../memberships";
import { findPlayerByLineUser } from "../players";
import { listOpenEventsForPlayer, respondToEvent } from "../rsvp";
import { addFriendUrl, getBasicId, prefilledMessageUrl } from "../system";
import { getTeam, listTeams, type LineChannel, type Team } from "../teams";
import type { Player } from "../db";
import * as O from "./match-messages";
import * as M from "./messages";
import { decodePostback } from "./postback";

// 隊伍官方帳號只給已綁定的本隊成員使用。註冊、選主隊、修改姓名都在系統官方帳號（飛鏢聯賽管理員）；
// 主隊核准後，玩家加入這裡的好友，系統自動綁定（比對不到時由隊伍管理員在後台綁定）。

export type LineEvent = {
  type: string;
  replyToken?: string;
  source?: { type?: string; userId?: string; groupId?: string };
  message?: { type: string; text?: string };
  postback?: { data: string };
};

/** 一次事件的處理環境：哪一隊的 Bot、哪一位使用者。 */
type Ctx = { team: Team; channel: LineChannel; userId: string };

// ---- 指令 -----------------------------------------------------------------

const COMMANDS: Record<string, "edit" | "races" | "events" | "profile" | "members" | "help"> = {
  註冊: "edit",
  修改資料: "edit",
  聯賽: "races",
  聯賽列表: "races",
  報名: "races",
  加入聯賽: "races",
  場次: "events",
  本週場次: "events",
  比賽: "events",
  成員: "members",
  成員介紹: "members",
  隊員: "members",
  選手: "members",
  我的資料: "profile",
  我的: "profile",
  個人資料: "profile",
  說明: "help",
  help: "help",
  選單: "help",
};

function me(ctx: Ctx) {
  return findPlayerByLineUser(ctx.team.id, ctx.userId);
}

/** 飛鏢聯賽管理員的加好友連結。 */
async function registerUrl(): Promise<string | null> {
  const basicId = await getBasicId("register");
  return basicId ? addFriendUrl(basicId) : null;
}

/**
 * 已綁定的成員直接回傳。否則記下這位好友並嘗試自動綁定（justBound 表示剛綁定）。
 * 加好友時（refresh）或第一次見到這個人，向 LINE 取一次名稱，之後用記下的。
 */
async function bindIfPossible(ctx: Ctx, refresh = false): Promise<{ player: Player | null; justBound: boolean }> {
  const existing = await me(ctx);
  if (existing && !refresh) return { player: existing, justBound: false };
  const [known] = await sql<{ display_name: string }[]>`
    SELECT display_name FROM team_line_friends WHERE team_id = ${ctx.team.id} AND line_user_id = ${ctx.userId}`;
  const displayName =
    known && !refresh ? known.display_name : ((await fetchProfile(ctx.channel, ctx.userId))?.displayName ?? known?.display_name ?? "");
  await recordFriend(ctx.team.id, ctx.userId, displayName, true);
  if (existing) return { player: existing, justBound: false };
  const player = await autoBindFriend(ctx.team.id, ctx.userId, displayName);
  return { player, justBound: Boolean(player) };
}

/** 還不是成員時回覆的訊息。 */
async function notMember(ctx: Ctx): Promise<LineMessage[]> {
  return M.notTeamMember(ctx.team.name, await registerUrl());
}

async function editProfile(): Promise<LineMessage[]> {
  const basicId = await getBasicId("register");
  return [M.editViaRegister(basicId ? prefilledMessageUrl(basicId, "修改資料") : null)];
}

async function showRaces(ctx: Ctx): Promise<LineMessage[]> {
  const player = await me(ctx);
  if (!player) return notMember(ctx);
  return [M.raceList(await listRacesForPlayer(ctx.team.id, player.id))];
}

async function showEvents(ctx: Ctx): Promise<LineMessage[]> {
  const player = await me(ctx);
  if (!player) return notMember(ctx);
  return [M.openEvents(await listOpenEventsForPlayer(player.id))];
}

async function showProfile(ctx: Ctx): Promise<LineMessage[]> {
  const player = await me(ctx);
  if (!player) return notMember(ctx);
  const basicId = await getBasicId("register");
  return [M.profile(player, await listRacesForPlayer(ctx.team.id, player.id), basicId ? prefilledMessageUrl(basicId, "修改資料") : null)];
}

/** 成員介紹只給已註冊的成員看。本隊顯示完整資料，其他隊伍只有成員資料、沒有出賽名單。 */
async function showMembers(ctx: Ctx, teamId: string = ctx.team.id): Promise<LineMessage[]> {
  if (!(await me(ctx))) return notMember(ctx);
  const own = teamId === ctx.team.id;
  const team = own ? ctx.team : await getTeam(teamId);
  if (!team) return [M.text("找不到這個隊伍。")];
  const [members, teams] = await Promise.all([listMembers(team.id), own ? listTeams() : Promise.resolve([])]);
  return [M.memberDirectory(members, { teamName: team.name, own, otherTeams: teams.filter((t) => t.id !== ctx.team.id) })];
}

async function showMember(ctx: Ctx, memberId: string): Promise<LineMessage[]> {
  if (!(await me(ctx))) return notMember(ctx);
  const member = await getMember(memberId);
  return [member ? M.memberCard(member, member.team_id === ctx.team.id) : M.text("找不到這位成員，可能已被移除。")];
}

async function runCommand(ctx: Ctx, command: (typeof COMMANDS)[string]): Promise<LineMessage[]> {
  switch (command) {
    case "edit":
      return editProfile();
    case "races":
      return showRaces(ctx);
    case "events":
      return showEvents(ctx);
    case "profile":
      return showProfile(ctx);
    case "members":
      return showMembers(ctx);
    case "help":
      return [M.help(ctx.team.name)];
  }
}

async function onText(ctx: Ctx, raw: string): Promise<LineMessage[]> {
  const input = raw.trim();
  const { player, justBound } = await bindIfPossible(ctx);
  if (!player) return notMember(ctx);
  if (justBound) return M.welcome(player, ctx.team.name, true);
  const command = COMMANDS[input] ?? COMMANDS[input.toLowerCase()];
  if (command) return runCommand(ctx, command);
  return [M.help(ctx.team.name)];
}

/** 收到入隊申請通知的人（隊長、副隊長、機器人擁有人）在 LINE 上審核。機器人擁有人可能還不是隊員，所以不要求已綁定。 */
async function decideApplicant(ctx: Ctx, applicationId: string, approve: boolean): Promise<LineMessage[]> {
  const reviewer = await findApplicationReviewer(ctx.team.id, applicationId, ctx.userId);
  if (!reviewer) return [O.officerOnly()];
  const result = await decideAndNotify(ctx.team, applicationId, approve, reviewer);
  switch (result.kind) {
    case "decided":
      return [O.applicationDecided(result.decision.name, approve, result.note)];
    case "already":
      return [O.applicationAlready(result.name, result.status, result.decidedBy)];
    case "not_found":
      return [M.text("找不到這筆入隊申請。")];
  }
}

/** 收到聯賽申請通知的人（隊長、副隊長、機器人擁有人）在 LINE 上審核；同入隊申請，不要求已綁定。 */
async function decideJoin(ctx: Ctx, raceId: string, playerId: string, approve: boolean): Promise<LineMessage[]> {
  const reviewer = await findJoinReviewer(ctx.team.id, raceId, playerId, ctx.userId);
  if (!reviewer) return [O.joinOfficerOnly()];
  const result = await decideJoinAndNotify(ctx.team.id, raceId, playerId, approve, reviewer);
  switch (result.kind) {
    case "decided":
      return [O.joinDecided(result.decision.playerName, result.decision.raceName, approve, result.note)];
    case "already":
      return [O.joinAlready(result.name, result.raceName, result.status, result.decidedBy)];
    case "not_found":
      return [M.text("找不到這筆聯賽申請，可能對方已經撤回。")];
  }
}

async function onPostback(ctx: Ctx, raw: string): Promise<LineMessage[]> {
  const data = decodePostback(raw);
  if (!data) return [M.help(ctx.team.name)];
  if (data.a === "app_decide") return decideApplicant(ctx, data.i, data.s === "yes");
  if (data.a === "join_decide") return decideJoin(ctx, data.r, data.p, data.s === "yes");
  const { player, justBound } = await bindIfPossible(ctx);
  if (!player) return notMember(ctx);
  if (justBound) return M.welcome(player, ctx.team.name, true);

  switch (data.a) {
    case "register":
      return editProfile();
    case "races":
      return showRaces(ctx);
    case "events":
      return showEvents(ctx);
    case "profile":
      return showProfile(ctx);
    case "members":
      return showMembers(ctx);
    case "team":
      return showMembers(ctx, data.t);
    case "member":
      return showMember(ctx, data.p);
    case "join": {
      const player = await me(ctx);
      if (!player) return notMember(ctx);
      const result = await requestJoin(ctx.team.id, player.id, data.r);
      if (result.kind !== "requested") return [M.joinResult(result)];
      const push = await announceJoinRequest(ctx.team.id, result.race.id, player.id);
      return [M.joinResult(result, push.sent.length > 0)];
    }
    case "leave": {
      const player = await me(ctx);
      if (!player) return notMember(ctx);
      const race = (await listRacesForPlayer(ctx.team.id, player.id)).find((r) => r.id === data.r);
      if (!race || (!race.member && race.request_status !== "pending")) return [M.text("你目前沒有加入或申請這個聯賽。")];
      return [M.leaveConfirm(race.id, race.name, race.member)];
    }
    case "leave_yes": {
      const player = await me(ctx);
      if (!player) return notMember(ctx);
      const name = await leaveRace(ctx.team.id, player.id, data.r);
      return [name ? M.left(name) : M.text("找不到這個聯賽。")];
    }
    case "rsvp": {
      const result = await respondToEvent(ctx.userId, data.e, data.s, "line", { teamId: ctx.team.id });
      switch (result.kind) {
        case "ok":
          return [M.rsvpOk(result.event, result.status, result.counts)];
        case "expired":
          return [M.expired(result.event, result.status)];
        case "locked":
          return [M.text(LINEUP_LOCKED_TEXT)];
        case "not_member":
          return [M.notMember(result.event)];
        case "not_registered":
          return notMember(ctx);
        case "not_found":
          return [M.eventNotFound()];
      }
    }
    default:
      return [M.help(ctx.team.name)];
  }
}

/** 處理一個 LINE 事件，回傳要回覆的訊息（可能為空）。只處理一對一聊天。 */
export async function handleLineEvent(team: Team, channel: LineChannel, event: LineEvent): Promise<LineMessage[]> {
  const userId = event.source?.type === "user" ? event.source.userId : undefined;
  if (!userId) return [];
  const ctx: Ctx = { team, channel, userId };

  switch (event.type) {
    case "follow": {
      const { player, justBound } = await bindIfPossible(ctx, true);
      return player ? M.welcome(player, team.name, justBound) : notMember(ctx);
    }
    case "unfollow":
      await recordFriend(team.id, userId, "", false);
      return [];
    case "message":
      if (event.message?.type !== "text") return [M.help(team.name)];
      return onText(ctx, event.message.text ?? "");
    case "postback":
      return onPostback(ctx, event.postback?.data ?? "");
    default:
      return [];
  }
}
