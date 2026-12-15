import { sql, type Player } from "./db";
import { queuePlayerRatings } from "./ratings/queue";

// 主隊機制：
// 1. 玩家在「註冊官方帳號」註冊（accounts），從隊伍清單選一隊送出申請（team_applications，pending）。
// 2. 主隊在主控台核准 → 建立該隊的成員資料（players，尚未連上 LINE），系統官方帳號推播主隊官方帳號的加好友按鈕。
// 3. 玩家加入主隊官方帳號好友 → 系統自動比對並綁定（同一個 LINE userId，或 LINE 名稱唯一相符）；
//    比對不到時，隊伍管理員在後台從「本隊官方帳號的好友」選擇並綁定。之後通知都由主隊官方帳號發送。
// 同一時間只能有一筆待確認或已核准的申請（資料庫唯一索引保證），被移出隊伍後才能再申請別隊。

export type Account = {
  id: string;
  line_user_id: string;
  name: string;
  nickname: string;
  line_display_name: string;
  line_followed: boolean;
  created_at: Date;
};

export type ApplicationStatus = "pending" | "approved" | "rejected" | "cancelled" | "removed";

export type Application = {
  id: string;
  account_id: string;
  team_id: string;
  team_name: string;
  /** 這一隊已被系統管理員停用：已核准的隊員可以直接改申請別隊。 */
  team_disabled: boolean;
  status: ApplicationStatus;
  player_id: string | null;
  /** 已在主隊官方帳號完成綁定。 */
  bound: boolean;
  requested_at: Date;
  decided_at: Date | null;
};

export async function findAccount(lineUserId: string): Promise<Account | null> {
  const [account] = await sql<Account[]>`
    SELECT id, line_user_id, name, nickname, line_display_name, line_followed, created_at
    FROM accounts WHERE line_user_id = ${lineUserId}`;
  return account ?? null;
}

/** 註冊或修改資料。已加入主隊的話，隊上的姓名、綽號一起更新。 */
export async function registerAccount(
  lineUserId: string,
  name: string,
  nickname: string,
  lineDisplayName: string,
): Promise<{ account: Account; created: boolean }> {
  return sql.begin(async (tx) => {
    const [row] = await tx<(Account & { created: boolean })[]>`
      INSERT INTO accounts (line_user_id, name, nickname, line_display_name)
      VALUES (${lineUserId}, ${name}, ${nickname}, ${lineDisplayName})
      ON CONFLICT (line_user_id) DO UPDATE
      SET name = EXCLUDED.name, nickname = EXCLUDED.nickname, line_followed = TRUE,
          line_display_name = COALESCE(NULLIF(EXCLUDED.line_display_name, ''), accounts.line_display_name)
      RETURNING id, line_user_id, name, nickname, line_display_name, line_followed, created_at, (xmax = 0) AS created`;
    await tx`UPDATE players SET name = ${name}, nickname = ${nickname} WHERE account_id = ${row.id}`;
    const { created, ...account } = row;
    return { account, created };
  });
}

export async function setAccountFollowed(lineUserId: string, followed: boolean): Promise<void> {
  await sql`UPDATE accounts SET line_followed = ${followed} WHERE line_user_id = ${lineUserId}`;
}

const applicationFields = () => sql`
  a.id, a.account_id, a.team_id, t.name AS team_name, (t.disabled_at IS NOT NULL) AS team_disabled, a.status, a.player_id,
  (p.line_user_id IS NOT NULL) AS bound, a.requested_at, a.decided_at`;

/** 目前的申請：待確認或已核准那一筆；沒有的話是最近一筆（讓玩家看到被婉拒或被移出）。 */
export async function currentApplication(accountId: string): Promise<Application | null> {
  const [app] = await sql<Application[]>`
    SELECT ${applicationFields()}
    FROM team_applications a JOIN teams t ON t.id = a.team_id LEFT JOIN players p ON p.id = a.player_id
    WHERE a.account_id = ${accountId}
    ORDER BY (a.status IN ('pending', 'approved')) DESC, a.id DESC LIMIT 1`;
  return app ?? null;
}

/** 還占用主隊名額：待確認，或已加入一個沒有停用的隊伍。 */
export function hasActiveTeam(app: Application | null): app is Application & { status: "pending" | "approved" } {
  return app?.status === "pending" || (app?.status === "approved" && !app.team_disabled);
}

export type TeamChoice = { id: string; name: string; members: number };

export function listTeamChoices() {
  return sql<TeamChoice[]>`
    SELECT t.id, t.name, (SELECT count(*)::int FROM players p WHERE p.team_id = t.id AND p.line_user_id IS NOT NULL) AS members
    FROM teams t WHERE t.disabled_at IS NULL ORDER BY t.id`;
}

export type ApplyResult =
  | { kind: "applied"; application: Application }
  | { kind: "has_active"; application: Application }
  | { kind: "team_not_found" };

export async function applyToTeam(accountId: string, teamId: string): Promise<ApplyResult> {
  if (!/^\d+$/.test(teamId)) return { kind: "team_not_found" };
  const active = await currentApplication(accountId);
  if (hasActiveTeam(active)) return { kind: "has_active", application: active };
  const open = await sql`SELECT 1 FROM teams WHERE id = ${teamId} AND disabled_at IS NULL`;
  if (open.length === 0) return { kind: "team_not_found" };
  // 原本的主隊已停用：改申請別隊時才離開，隊伍恢復前沒有換隊的人不受影響。
  if (active?.status === "approved" && active.player_id) await removeFromTeam(active.team_id, active.player_id);
  const inserted = await sql<{ id: string }[]>`
    INSERT INTO team_applications (account_id, team_id)
    SELECT ${accountId}, id FROM teams WHERE id = ${teamId} AND disabled_at IS NULL
    ON CONFLICT DO NOTHING
    RETURNING id`;
  const application = await currentApplication(accountId);
  if (inserted.length === 0) {
    // 唯一索引擋下：同時按了兩次，或同時申請了別隊。
    if (hasActiveTeam(application)) return { kind: "has_active", application };
    return { kind: "team_not_found" };
  }
  return { kind: "applied", application: application! };
}

/** 撤回待確認的申請。 */
export async function cancelApplication(accountId: string): Promise<string | null> {
  const [row] = await sql<{ team_name: string }[]>`
    UPDATE team_applications a SET status = 'cancelled', ended_at = now()
    FROM teams t
    WHERE a.account_id = ${accountId} AND a.status = 'pending' AND t.id = a.team_id
    RETURNING t.name AS team_name`;
  return row?.team_name ?? null;
}

// ---- 主隊審核 -----------------------------------------------------------------

export type TeamApplication = Application & { name: string; nickname: string; line_display_name: string };

export function listTeamApplications(teamId: string, statuses: ApplicationStatus[], limit = 100) {
  return sql<TeamApplication[]>`
    SELECT ${applicationFields()}, ac.name, ac.nickname, ac.line_display_name
    FROM team_applications a
    JOIN teams t ON t.id = a.team_id
    JOIN accounts ac ON ac.id = a.account_id
    LEFT JOIN players p ON p.id = a.player_id
    WHERE a.team_id = ${teamId} AND a.status = ANY(${statuses})
    ORDER BY COALESCE(a.decided_at, a.requested_at) DESC LIMIT ${limit}`;
}

export async function countPendingApplications(teamId: string): Promise<number> {
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM team_applications WHERE team_id = ${teamId} AND status = 'pending'`;
  return n;
}

/** 單一申請目前的狀態與決定的人（隊長按到已處理過的申請時顯示）。 */
export async function getApplicationInfo(teamId: string, applicationId: string) {
  if (!/^\d+$/.test(applicationId)) return null;
  const [row] = await sql<{ name: string; nickname: string; status: ApplicationStatus; decided_by: string }[]>`
    SELECT ac.name, ac.nickname, a.status, a.decided_by FROM team_applications a JOIN accounts ac ON ac.id = a.account_id
    WHERE a.id = ${applicationId} AND a.team_id = ${teamId}`;
  return row ?? null;
}

export type ApplicationDecision = {
  name: string;
  approved: boolean;
  playerId: string | null;
  /** 申請人在系統官方帳號的 LINE userId（用來通知結果）。 */
  accountLineUserId: string;
  accountFollowed: boolean;
  /** 核准時已經是主隊官方帳號的好友，當場自動綁定。 */
  bound: boolean;
};

/** 主隊核准或婉拒。核准時建立成員資料，並嘗試和本隊官方帳號的好友自動綁定。已處理過回傳 null。 */
export async function decideApplication(teamId: string, applicationId: string, approve: boolean, by = "主控台"): Promise<ApplicationDecision | null> {
  if (!/^\d+$/.test(applicationId)) return null;
  return sql.begin(async (tx) => {
    const [app] = await tx<{ account_id: string; name: string; nickname: string; line_display_name: string; line_user_id: string; line_followed: boolean }[]>`
      SELECT a.account_id, ac.name, ac.nickname, ac.line_display_name, ac.line_user_id, ac.line_followed
      FROM team_applications a JOIN accounts ac ON ac.id = a.account_id
      WHERE a.id = ${applicationId} AND a.team_id = ${teamId} AND a.status = 'pending'
      FOR UPDATE OF a`;
    if (!app) return null;
    if (!approve) {
      await tx`UPDATE team_applications SET status = 'rejected', decided_at = now(), ended_at = now(), decided_by = ${by} WHERE id = ${applicationId}`;
      return { name: app.name, approved: false, playerId: null, accountLineUserId: app.line_user_id, accountFollowed: app.line_followed, bound: false };
    }
    // 之前被移出同一隊時，舊的成員資料已和帳號脫鉤；這裡一律建立新的一筆。
    const [player] = await tx<{ id: string }[]>`
      INSERT INTO players (team_id, name, nickname, line_display_name, account_id)
      VALUES (${teamId}, ${app.name}, ${app.nickname}, ${app.line_display_name}, ${app.account_id})
      RETURNING id`;
    await tx`
      UPDATE team_applications SET status = 'approved', decided_at = now(), player_id = ${player.id}, decided_by = ${by}
      WHERE id = ${applicationId}`;
    return { name: app.name, approved: true, playerId: player.id, accountLineUserId: app.line_user_id, accountFollowed: app.line_followed, bound: false };
  }).then(async (result) => {
    if (result?.approved && result.playerId) {
      result.bound = await autoBindPlayer(teamId, result.playerId);
      await queuePlayerRatings([result.playerId], "入隊");
    }
    return result;
  });
}

/**
 * 移出隊伍：退出所有聯賽、撤銷待審的聯賽申請，成員資料和 LINE 脫鉤（保留出賽紀錄，畫面上成為未綁定的舊資料）。
 * 之後這位玩家可以再申請任何一隊。回傳 false 表示這位成員不是經由入隊申請加入的。
 */
export async function removeFromTeam(teamId: string, playerId: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    const ended = await tx`
      UPDATE team_applications SET status = 'removed', ended_at = now()
      WHERE team_id = ${teamId} AND player_id = ${playerId} AND status = 'approved'
      RETURNING id`;
    if (ended.length === 0) return false;
    await tx`DELETE FROM race_players WHERE player_id = ${playerId}`;
    await tx`DELETE FROM race_join_requests WHERE player_id = ${playerId} AND status = 'pending'`;
    // 隊長／副隊長被移出時一併卸任。
    await tx`
      UPDATE teams SET captain_player_id = NULLIF(captain_player_id, ${playerId}),
                       vice_captain_player_id = NULLIF(vice_captain_player_id, ${playerId})
      WHERE id = ${teamId}`;
    await tx`
      UPDATE players SET account_id = NULL, line_user_id = NULL, line_followed = FALSE
      WHERE id = ${playerId} AND team_id = ${teamId}`;
    return true;
  });
}

/** 刪除成員之前呼叫：經由入隊申請加入的成員視同被移出，玩家才能再申請別隊。 */
export async function endApplicationForPlayer(teamId: string, playerId: string): Promise<void> {
  await sql`
    UPDATE team_applications SET status = 'removed', ended_at = now()
    WHERE team_id = ${teamId} AND player_id = ${playerId} AND status = 'approved'`;
}

// ---- 綁定主隊官方帳號 ---------------------------------------------------------------
// 不同 Provider 的官方帳號拿到的 LINE userId 不同，所以用以下順序比對：
// 1. 同一個 userId（主隊官方帳號和系統官方帳號在同一個 Provider 下）。
// 2. 主隊官方帳號取得的 LINE 名稱，和註冊時的 LINE 名稱相同，且在「已核准、尚未綁定」的人之中唯一。
// 比對不到（例如改過 LINE 名稱、同名）就留給隊伍管理員在後台手動綁定。

export type TeamFriend = { line_user_id: string; display_name: string; followed: boolean; first_seen_at: Date };

/** 記錄主隊官方帳號的好友（加好友、傳訊息時呼叫）。 */
export async function recordFriend(teamId: string, lineUserId: string, displayName: string, followed = true): Promise<void> {
  await sql`
    INSERT INTO team_line_friends (team_id, line_user_id, display_name, followed)
    VALUES (${teamId}, ${lineUserId}, ${displayName}, ${followed})
    ON CONFLICT (team_id, line_user_id) DO UPDATE
    SET followed = EXCLUDED.followed, updated_at = now(),
        display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), team_line_friends.display_name)`;
  await sql`UPDATE players SET line_followed = ${followed} WHERE team_id = ${teamId} AND line_user_id = ${lineUserId}`;
}

/** 本隊官方帳號中還沒有綁定任何成員的好友。 */
export function listUnboundFriends(teamId: string) {
  return sql<TeamFriend[]>`
    SELECT f.line_user_id, f.display_name, f.followed, f.first_seen_at FROM team_line_friends f
    WHERE f.team_id = ${teamId}
      AND NOT EXISTS (SELECT 1 FROM players p WHERE p.team_id = f.team_id AND p.line_user_id = f.line_user_id)
    ORDER BY f.followed DESC, f.first_seen_at DESC`;
}

type Candidate = { player_id: string; account_line_user_id: string; line_display_name: string };

/** 已核准入隊、還沒連上 LINE 的成員。 */
function unboundMembers(teamId: string) {
  return sql<Candidate[]>`
    SELECT p.id AS player_id, ac.line_user_id AS account_line_user_id, ac.line_display_name
    FROM team_applications a
    JOIN players p ON p.id = a.player_id
    JOIN accounts ac ON ac.id = a.account_id
    WHERE a.team_id = ${teamId} AND a.status = 'approved' AND p.line_user_id IS NULL`;
}

/** 把成員連上主隊官方帳號的 LINE 帳號。這個 LINE 帳號已綁定其他成員時回傳 false。 */
export async function bindPlayerLine(teamId: string, playerId: string, lineUserId: string): Promise<boolean> {
  const [friend] = await sql<{ display_name: string; followed: boolean }[]>`
    SELECT display_name, followed FROM team_line_friends WHERE team_id = ${teamId} AND line_user_id = ${lineUserId}`;
  if (!friend) return false;
  const rows = await sql`
    UPDATE players
    SET line_user_id = ${lineUserId}, line_followed = ${friend.followed}, registered_at = COALESCE(registered_at, now()),
        line_display_name = COALESCE(NULLIF(${friend.display_name}, ''), line_display_name)
    WHERE id = ${playerId} AND team_id = ${teamId} AND line_user_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM players o WHERE o.team_id = ${teamId} AND o.line_user_id = ${lineUserId})
    RETURNING id`;
  return rows.length > 0;
}

/** 解除綁定：成員資料保留，LINE 帳號回到「尚未綁定的好友」。 */
export async function unbindPlayerLine(teamId: string, playerId: string): Promise<boolean> {
  const rows = await sql`
    UPDATE players SET line_user_id = NULL, line_followed = FALSE
    WHERE id = ${playerId} AND team_id = ${teamId} AND line_user_id IS NOT NULL RETURNING id`;
  return rows.length > 0;
}

/** 新好友（或傳訊息的未綁定好友）：找出對應的成員並綁定。回傳綁定的成員。 */
export async function autoBindFriend(teamId: string, lineUserId: string, displayName: string): Promise<Player | null> {
  const candidates = await unboundMembers(teamId);
  const same = candidates.find((c) => c.account_line_user_id === lineUserId);
  const byName = displayName ? candidates.filter((c) => c.line_display_name === displayName) : [];
  const target = same ?? (byName.length === 1 ? byName[0] : null);
  if (!target) return null;
  // 同名的好友不只一位時，無法確定是誰，留給管理員。
  if (!same) {
    const [{ n }] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM team_line_friends f
      WHERE f.team_id = ${teamId} AND f.display_name = ${displayName}
        AND NOT EXISTS (SELECT 1 FROM players p WHERE p.team_id = f.team_id AND p.line_user_id = f.line_user_id)`;
    if (n !== 1) return null;
  }
  if (!(await bindPlayerLine(teamId, target.player_id, lineUserId))) return null;
  const [player] = await sql<Player[]>`
    SELECT id, team_id, name, nickname, note, level, line_user_id, line_display_name, line_followed, registered_at
    FROM players WHERE id = ${target.player_id}`;
  return player ?? null;
}

/** 剛核准的成員：如果對方已經先加了主隊官方帳號好友，當場比對綁定。 */
async function autoBindPlayer(teamId: string, playerId: string): Promise<boolean> {
  const [target] = (await unboundMembers(teamId)).filter((c) => c.player_id === playerId);
  if (!target) return false;
  const friends = await listUnboundFriends(teamId);
  const same = friends.find((f) => f.line_user_id === target.account_line_user_id);
  if (same) return bindPlayerLine(teamId, playerId, same.line_user_id);
  if (!target.line_display_name) return false;
  const byName = friends.filter((f) => f.display_name === target.line_display_name);
  const sameNameMembers = (await unboundMembers(teamId)).filter((c) => c.line_display_name === target.line_display_name);
  if (byName.length !== 1 || sameNameMembers.length !== 1) return false;
  return bindPlayerLine(teamId, playerId, byName[0].line_user_id);
}

// ---- 系統管理 -----------------------------------------------------------------

export type TeamOverview = {
  id: string;
  name: string;
  login: string;
  disabled_at: Date | null;
  created_at: Date;
  members: number;
  bound: number;
  pending_applications: number;
  races: number;
  line_configured: boolean;
};

export function listTeamOverview() {
  return sql<TeamOverview[]>`
    SELECT t.id, t.name, t.login, t.disabled_at, t.created_at,
      (SELECT count(*)::int FROM players p WHERE p.team_id = t.id) AS members,
      (SELECT count(*)::int FROM players p WHERE p.team_id = t.id AND p.line_user_id IS NOT NULL) AS bound,
      (SELECT count(*)::int FROM team_applications a WHERE a.team_id = t.id AND a.status = 'pending') AS pending_applications,
      (SELECT count(*)::int FROM races r WHERE r.team_id = t.id AND r.active) AS races,
      (t.line_secret_enc IS NOT NULL AND t.line_token_enc IS NOT NULL) AS line_configured
    FROM teams t ORDER BY (t.disabled_at IS NOT NULL), t.id`;
}

export type SystemApplication = TeamApplication;

export function listAllApplications(statuses: ApplicationStatus[], limit = 100) {
  return sql<SystemApplication[]>`
    SELECT ${applicationFields()}, ac.name, ac.nickname, ac.line_display_name
    FROM team_applications a
    JOIN teams t ON t.id = a.team_id
    JOIN accounts ac ON ac.id = a.account_id
    LEFT JOIN players p ON p.id = a.player_id
    WHERE a.status = ANY(${statuses})
    ORDER BY COALESCE(a.decided_at, a.requested_at) DESC LIMIT ${limit}`;
}

export type AccountOverview = Account & { team_name: string | null; status: ApplicationStatus | null; bound: boolean };

/** 所有在註冊官方帳號註冊的玩家，以及目前的主隊狀態。 */
export function listAccounts() {
  return sql<AccountOverview[]>`
    SELECT ac.id, ac.line_user_id, ac.name, ac.nickname, ac.line_display_name, ac.line_followed, ac.created_at,
      cur.team_name, cur.status, COALESCE(cur.bound, FALSE) AS bound
    FROM accounts ac
    LEFT JOIN LATERAL (
      SELECT t.name AS team_name, a.status, (p.line_user_id IS NOT NULL) AS bound
      FROM team_applications a JOIN teams t ON t.id = a.team_id LEFT JOIN players p ON p.id = a.player_id
      WHERE a.account_id = ac.id
      ORDER BY (a.status IN ('pending', 'approved')) DESC, a.id DESC LIMIT 1
    ) cur ON TRUE
    ORDER BY ac.created_at DESC`;
}
