import { sql, type Player } from "./db";

export const NAME_MAX = 20;
export const LEVEL_MAX = 20;

/** 姓名與綽號的檢查。回傳錯誤訊息，正確則回傳 null。 */
export function validateName(value: string, label: string, required: boolean): string | null {
  if (!value) return required ? `請輸入${label}` : null;
  if (value.length > NAME_MAX) return `${label}最多 ${NAME_MAX} 個字`;
  if (/[\r\n\t]/.test(value)) return `${label}不可換行`;
  return null;
}

/** 這個 LINE 使用者在該隊的成員資料。停用的隊伍一律回傳 null，LINE 與 API 都不能操作。 */
export async function findPlayerByLineUser(teamId: string, lineUserId: string): Promise<Player | null> {
  const [player] = await sql<Player[]>`
    SELECT id, team_id, name, nickname, note, level, line_user_id, line_display_name, line_followed, registered_at
    FROM players WHERE team_id = ${teamId} AND line_user_id = ${lineUserId}
      AND EXISTS (SELECT 1 FROM teams t WHERE t.id = team_id AND t.disabled_at IS NULL)`;
  return player ?? null;
}

