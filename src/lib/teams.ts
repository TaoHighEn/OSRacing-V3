import { sql } from "./db";
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from "./secrets";

/** disabled_at：系統管理員停用的時間，NULL 表示正常。停用的影響見 team-admin.ts。 */
export type Team = { id: string; name: string; login: string; disabled_at: Date | null };

/** 推播與回覆時使用的 LINE Channel。本機模擬模式下 token 可以是 null。 */
export type LineChannel = { teamId: string; secret: string | null; token: string | null; webhookUrl: string | null };

export const TEAM_NAME_MAX = 30;
export const LOGIN_PATTERN = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
export const PASSWORD_MIN = 8;

export function normalizeLogin(value: string): string {
  return value.trim().toLowerCase();
}

export function validateTeamName(name: string): string | null {
  if (!name) return "請輸入隊伍名稱";
  if (name.length > TEAM_NAME_MAX) return `隊伍名稱最多 ${TEAM_NAME_MAX} 個字`;
  if (/[\r\n\t]/.test(name)) return "隊伍名稱不可換行";
  return null;
}

export function validateLogin(login: string): string | null {
  return LOGIN_PATTERN.test(login) ? null : "帳號需為 3～32 個英數字（可含 _ . -），且以英數字開頭";
}

export function validatePassword(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `密碼至少 ${PASSWORD_MIN} 個字元`;
  if (password.length > 128) return "密碼太長";
  return null;
}

export async function getTeam(id: string): Promise<Team | null> {
  if (!/^\d+$/.test(id)) return null;
  const [team] = await sql<Team[]>`SELECT id, name, login, disabled_at FROM teams WHERE id = ${id}`;
  return team ?? null;
}

/** 使用中的隊伍（不含停用）。給 Bot 的「其他隊伍」使用。 */
export function listTeams() {
  return sql<Team[]>`SELECT id, name, login, disabled_at FROM teams WHERE disabled_at IS NULL ORDER BY id`;
}

/** 驗證帳號密碼；停用的隊伍也會通過，由呼叫端檢查 disabled_at。升級前的隊伍沒有密碼雜湊，首次登入用 ADMIN_PASSWORD，成功後改存雜湊。 */
export async function verifyLogin(login: string, password: string): Promise<(Team & { password_hash: string }) | null> {
  const [team] = await sql<(Team & { password_hash: string | null })[]>`
    SELECT id, name, login, disabled_at, password_hash FROM teams WHERE login = ${normalizeLogin(login)}`;
  if (!team) {
    // 帳號不存在時也做一次雜湊，回應時間不洩漏帳號是否存在。
    await verifyPassword(password, "scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    return null;
  }
  if (team.password_hash) {
    return (await verifyPassword(password, team.password_hash)) ? { ...team, password_hash: team.password_hash } : null;
  }
  const legacy = process.env.ADMIN_PASSWORD;
  if (!legacy || password !== legacy) return null;
  const hash = await hashPassword(password);
  await sql`UPDATE teams SET password_hash = ${hash} WHERE id = ${team.id} AND password_hash IS NULL`;
  return { ...team, password_hash: hash };
}

export async function getPasswordHash(teamId: string): Promise<string | null> {
  const [row] = await sql<{ password_hash: string | null }[]>`SELECT password_hash FROM teams WHERE id = ${teamId}`;
  return row?.password_hash ?? null;
}

export type CreateTeamResult = { team: Team } | { error: string };

export async function createTeam(name: string, rawLogin: string, password: string): Promise<CreateTeamResult> {
  const login = normalizeLogin(rawLogin);
  const error =
    validateTeamName(name) ??
    validateLogin(login) ??
    validatePassword(password);
  if (error) return { error };
  const hash = await hashPassword(password);
  const [team] = await sql<Team[]>`
    INSERT INTO teams (name, login, password_hash) VALUES (${name}, ${login}, ${hash})
    ON CONFLICT (login) DO NOTHING
    RETURNING id, name, login, disabled_at`;
  return team ? { team } : { error: "這個帳號已被使用" };
}

export async function renameTeam(teamId: string, name: string): Promise<void> {
  await sql`UPDATE teams SET name = ${name} WHERE id = ${teamId}`;
}

export async function changePassword(teamId: string, password: string): Promise<void> {
  await sql`UPDATE teams SET password_hash = ${await hashPassword(password)} WHERE id = ${teamId}`;
}

// ---- LINE 金鑰 ---------------------------------------------------------------

type ChannelRow = { id: string; line_secret_enc: string | null; line_token_enc: string | null; line_webhook_url: string | null; first: boolean };

/**
 * 隊伍的 LINE Channel。金鑰與 Webhook 網址都存在資料庫。
 * 升級前只有一個隊伍、金鑰放在環境變數：第一個隊伍讀到空值時，把環境變數一次搬進資料庫，之後不再讀環境變數。
 */
export async function getLineChannel(teamId: string): Promise<LineChannel> {
  const [row] = await sql<ChannelRow[]>`
    SELECT id, line_secret_enc, line_token_enc, line_webhook_url, id = (SELECT min(id) FROM teams) AS first
    FROM teams WHERE id = ${teamId}`;
  if (!row) throw new Error("找不到隊伍");
  if (row.first && !row.line_secret_enc && !row.line_token_enc) {
    const secret = process.env.LINE_CHANNEL_SECRET ?? "";
    const token = process.env.LINE_CHANNEL_ACCESS_TOKEN ?? "";
    if (secret || token) {
      await saveLineSettings(teamId, { secret, token });
      return { teamId, secret: secret || null, token: token || null, webhookUrl: row.line_webhook_url };
    }
  }
  return {
    teamId,
    secret: decryptSecret(row.line_secret_enc),
    token: decryptSecret(row.line_token_enc),
    webhookUrl: row.line_webhook_url,
  };
}

/** secret / token 為空字串表示不變更；webhookUrl 為空字串表示改回預設網址，undefined 表示不變更。 */
export async function saveLineSettings(
  teamId: string,
  input: { secret?: string; token?: string; webhookUrl?: string },
): Promise<void> {
  await sql`
    UPDATE teams SET
      line_secret_enc = COALESCE(${input.secret ? encryptSecret(input.secret) : null}, line_secret_enc),
      line_token_enc = COALESCE(${input.token ? encryptSecret(input.token) : null}, line_token_enc),
      line_webhook_url = ${input.webhookUrl === undefined ? sql`line_webhook_url` : input.webhookUrl || null}
    WHERE id = ${teamId}`;
}

/**
 * 這組 Channel Secret／Access Token 是否已經被別隊（或系統官方帳號）使用。
 * 同一個官方帳號只能接一個 Webhook，給兩隊用會讓其中一隊收不到加好友、綁定與按鈕事件。
 * 回傳使用中的名稱，沒有重複時回傳 null。
 */
export async function findChannelOwner(teamId: string, input: { secret?: string; token?: string }): Promise<string | null> {
  const wanted = [input.secret, input.token].filter((v): v is string => Boolean(v));
  if (wanted.length === 0) return null;
  const rows = await sql<{ name: string; line_secret_enc: string | null; line_token_enc: string | null }[]>`
    SELECT name, line_secret_enc, line_token_enc FROM teams WHERE id <> ${teamId} AND (line_secret_enc IS NOT NULL OR line_token_enc IS NOT NULL) ORDER BY id`;
  for (const row of rows) {
    const used = [decryptSecret(row.line_secret_enc), decryptSecret(row.line_token_enc)];
    if (wanted.some((v) => used.includes(v))) return `「${row.name}」`;
  }
  const system = await sql<{ value: string | null }[]>`SELECT value FROM settings WHERE key IN ('line_register_secret', 'line_register_token')`;
  if (system.some((r) => wanted.includes(decryptSecret(r.value) ?? ""))) return "系統官方帳號（飛鏢聯賽管理員）";
  return null;
}

export async function clearLineCredentials(teamId: string): Promise<void> {
  await sql`UPDATE teams SET line_secret_enc = NULL, line_token_enc = NULL WHERE id = ${teamId}`;
}

// ---- 隊伍設定 -----------------------------------------------------------------

export async function getTeamSetting(teamId: string, key: string): Promise<string | null> {
  const [row] = await sql<{ value: string }[]>`SELECT value FROM team_settings WHERE team_id = ${teamId} AND key = ${key}`;
  return row?.value ?? null;
}

export async function setTeamSetting(teamId: string, key: string, value: string): Promise<void> {
  await sql`
    INSERT INTO team_settings (team_id, key, value) VALUES (${teamId}, ${key}, ${value})
    ON CONFLICT (team_id, key) DO UPDATE SET value = EXCLUDED.value`;
}
