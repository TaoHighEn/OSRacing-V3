import { playerLabel, sql } from "./db";
import { isDryRun, pushMessages, type LineMessage } from "./line";
import { getLineChannel, getTeam } from "./teams";

// 隊長、副隊長。沒有設定隊長時，由機器人擁有人（LINE Developers 的 Your user ID）擔任隊長；副隊長可以不指定。
// 需要隊長處理的通知（入隊申請、雙方排賽、戰績確認）一律由本隊自己的 LINE 官方帳號推播。
// 入隊申請另外一律通知機器人擁有人（有設定隊長時也通知），收到通知的人都可以審核。

/** owner：沒有隊長時代理隊長的機器人擁有人；bot_owner：有隊長時，另外收到入隊申請的機器人擁有人。 */
export type OfficerRole = "captain" | "vice" | "owner" | "bot_owner";
export const ROLE_LABEL: Record<OfficerRole, string> = { captain: "隊長", vice: "副隊長", owner: "隊長（機器人擁有人）", bot_owner: "機器人擁有人" };

export type Officer = {
  role: OfficerRole;
  player_id: string | null;
  label: string;
  line_user_id: string | null;
  /** 已綁定 LINE 且沒有封鎖，收得到推播。 */
  reachable: boolean;
};

type Row = { role: "captain" | "vice"; id: string; name: string; nickname: string; line_user_id: string | null; line_followed: boolean };

/**
 * 目前的隊長與副隊長，隊長在前。都沒設定、也沒填機器人擁有人時回傳空陣列。
 * withOwner：有隊長時也加上機器人擁有人（入隊申請用）。
 */
export async function listOfficers(teamId: string, options: { withOwner?: boolean } = {}): Promise<Officer[]> {
  const rows = await sql<Row[]>`
    SELECT CASE WHEN p.id = t.captain_player_id THEN 'captain' ELSE 'vice' END AS role,
           p.id, p.name, p.nickname, p.line_user_id, p.line_followed
    FROM teams t JOIN players p ON p.team_id = t.id AND p.id IN (t.captain_player_id, t.vice_captain_player_id)
    WHERE t.id = ${teamId} ORDER BY role`;
  const officers: Officer[] = rows.map((r) => ({
    role: r.role,
    player_id: r.id,
    label: playerLabel(r),
    line_user_id: r.line_user_id,
    reachable: Boolean(r.line_user_id && r.line_followed),
  }));
  const hasCaptain = officers.some((o) => o.role === "captain");
  if (hasCaptain && !options.withOwner) return officers;

  const [owner] = await sql<{ line_user_id: string; player_id: string | null; name: string | null; nickname: string | null; display_name: string | null; followed: boolean }[]>`
    SELECT t.owner_line_user_id AS line_user_id, p.id AS player_id, p.name, p.nickname, f.display_name, COALESCE(f.followed, TRUE) AS followed
    FROM teams t
    LEFT JOIN players p ON p.team_id = t.id AND p.line_user_id = t.owner_line_user_id
    LEFT JOIN team_line_friends f ON f.team_id = t.id AND f.line_user_id = t.owner_line_user_id
    WHERE t.id = ${teamId} AND t.owner_line_user_id IS NOT NULL`;
  if (!owner) return officers;
  if (hasCaptain) {
    // 擁有人已經是隊長或副隊長時只算一次。
    if (officers.some((o) => o.line_user_id === owner.line_user_id)) return officers;
    return [
      ...officers,
      {
        role: "bot_owner",
        player_id: owner.player_id,
        label: owner.name ? playerLabel({ name: owner.name, nickname: owner.nickname ?? "" }) : owner.display_name || "機器人擁有人",
        line_user_id: owner.line_user_id,
        reachable: owner.followed,
      },
    ];
  }
  // 擁有人同時是副隊長時只算一次，以隊長身分為準。
  return [
    {
      role: "owner",
      player_id: owner.player_id,
      label: owner.name ? playerLabel({ name: owner.name, nickname: owner.nickname ?? "" }) : owner.display_name || "機器人擁有人",
      line_user_id: owner.line_user_id,
      reachable: owner.followed,
    },
    ...officers.filter((o) => o.line_user_id !== owner.line_user_id),
  ];
}

/** 這個 LINE 使用者是不是本隊目前的隊長／副隊長。LINE 按鈕的權限以按下當時的設定為準。 */
export async function findOfficer(teamId: string, lineUserId: string): Promise<Officer | null> {
  return (await listOfficers(teamId)).find((o) => o.line_user_id === lineUserId) ?? null;
}

/** sentTo：實際送達的 LINE User ID。 */
export type OfficerPush = { sent: string[]; failed: string[]; sentTo?: string[] };

/** 透過本隊官方帳號推播給隊長、副隊長。失敗不丟例外，由呼叫端決定怎麼顯示。 */
export async function pushToOfficers(teamId: string, messages: LineMessage[], options: { withOwner?: boolean } = {}): Promise<OfficerPush> {
  const result: OfficerPush = { sent: [], failed: [], sentTo: [] };
  if ((await getTeam(teamId))?.disabled_at) return { sent: [], failed: ["隊伍已停用"] };
  const officers = await listOfficers(teamId, options);
  if (officers.length === 0) return { sent: [], failed: ["尚未設定隊長"] };
  const channel = await getLineChannel(teamId);
  if (!channel.token && !isDryRun()) return { sent: [], failed: ["隊伍尚未設定 LINE 官方帳號"] };
  for (const officer of officers) {
    const who = `${ROLE_LABEL[officer.role]} ${officer.label}`;
    if (!officer.reachable) {
      result.failed.push(`${who}（未綁定或已封鎖 LINE）`);
      continue;
    }
    try {
      await pushMessages(channel, officer.line_user_id!, messages);
      result.sent.push(who);
      result.sentTo!.push(officer.line_user_id!);
    } catch (err) {
      console.error(`[officers] 隊伍 ${teamId} 推播給${who}失敗：`, err);
      result.failed.push(`${who}（傳送失敗）`);
    }
  }
  return result;
}

export function describePush(push: OfficerPush): string {
  const parts = [];
  if (push.sent.length) parts.push(`已通知 ${push.sent.join("、")}`);
  if (push.failed.length) parts.push(`未送達：${push.failed.join("、")}`);
  return parts.join("；");
}

// ---- 設定 -------------------------------------------------------------------

export type TeamProfile = {
  captain_player_id: string | null;
  vice_captain_player_id: string | null;
  owner_line_user_id: string | null;
  venue_name: string;
  venue_address: string;
};

export async function getTeamProfile(teamId: string): Promise<TeamProfile> {
  const [row] = await sql<TeamProfile[]>`
    SELECT captain_player_id, vice_captain_player_id, owner_line_user_id, venue_name, venue_address FROM teams WHERE id = ${teamId}`;
  if (!row) throw new Error("找不到隊伍");
  return row;
}

const LINE_USER_ID = /^U[0-9A-Za-z]{32}$/;

/** 設定隊長、副隊長（空字串表示不指定）與機器人擁有人。回傳錯誤訊息，成功回傳 null。 */
export async function saveOfficers(teamId: string, input: { captainId: string; viceId: string; ownerLineUserId: string }): Promise<string | null> {
  const { captainId, viceId, ownerLineUserId } = input;
  if (captainId && captainId === viceId) return "隊長與副隊長不能是同一人";
  if (ownerLineUserId && !LINE_USER_ID.test(ownerLineUserId)) return "機器人擁有人的 LINE User ID 格式不正確（U 開頭，共 33 碼）";
  const chosen = [captainId, viceId].filter(Boolean);
  if (chosen.some((id) => !/^\d+$/.test(id))) return "請選擇本隊成員";
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM players WHERE team_id = ${teamId} AND id = ANY(${chosen}::bigint[])`;
  if (n !== chosen.length) return "隊長與副隊長必須是本隊成員";
  await sql`
    UPDATE teams SET captain_player_id = ${captainId || null}, vice_captain_player_id = ${viceId || null},
                     owner_line_user_id = ${ownerLineUserId || null}
    WHERE id = ${teamId}`;
  return null;
}

export const VENUE_NAME_MAX = 40;
export const VENUE_ADDRESS_MAX = 120;

export function validateVenue(name: string, address: string): string | null {
  if (name.length > VENUE_NAME_MAX) return `主店名稱最多 ${VENUE_NAME_MAX} 個字`;
  if (address.length > VENUE_ADDRESS_MAX) return `主店地址最多 ${VENUE_ADDRESS_MAX} 個字`;
  if (/[\r\n\t]/.test(name + address)) return "主店名稱與地址不可換行";
  return null;
}

export async function saveVenue(teamId: string, name: string, address: string): Promise<string | null> {
  const error = validateVenue(name, address);
  if (error) return error;
  await sql`UPDATE teams SET venue_name = ${name}, venue_address = ${address} WHERE id = ${teamId}`;
  return null;
}
