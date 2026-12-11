import type { TeamFriend } from "@/lib/accounts";
import { bindPlayerAction } from "./actions";
import { ConfirmButton } from "./ui";

/** 從本隊官方帳號「尚未綁定的好友」選一位，綁定到這位成員。LINE 名稱相同的排在最前面並預先選好。 */
export function BindForm({
  playerId,
  playerName,
  lineName,
  friends,
  back,
}: {
  playerId: string;
  playerName: string;
  /** 註冊時的 LINE 名稱，用來預先選好。 */
  lineName: string;
  friends: TeamFriend[];
  back: string;
}) {
  if (friends.length === 0) {
    return <span className="faint">本隊官方帳號目前沒有尚未綁定的好友。請對方先加入本隊官方帳號好友。</span>;
  }
  const sorted = [...friends].sort((a, b) => Number(b.display_name === lineName) - Number(a.display_name === lineName));
  const match = sorted.find((f) => f.display_name === lineName);
  return (
    <form action={bindPlayerAction.bind(null, playerId)} className="row nowrap">
      <input type="hidden" name="back" value={back} />
      <select name="line_user_id" required defaultValue={match?.line_user_id ?? ""} aria-label="選擇 LINE 好友">
        <option value="" disabled>選擇本隊官方帳號的好友</option>
        {sorted.map((f) => (
          <option key={f.line_user_id} value={f.line_user_id}>
            {f.display_name || "（沒有名稱）"}
            {f.display_name === lineName ? "（名稱相符）" : ""}
            {f.followed ? "" : "（已封鎖）"}
          </option>
        ))}
      </select>
      <ConfirmButton className="sm" message={`確定把選擇的 LINE 帳號綁定到「${playerName}」嗎？之後這個 LINE 會收到本隊的比賽通知。`}>綁定</ConfirmButton>
    </form>
  );
}
