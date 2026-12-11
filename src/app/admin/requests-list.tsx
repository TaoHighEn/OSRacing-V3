import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { formatInstant } from "@/lib/dates";
import type { PendingRequest } from "@/lib/memberships";
import { decideJoin } from "./actions";

/** 待審核的加入申請，總覽與申請頁共用。 */
export function RequestsList({ requests, backPath }: { requests: PendingRequest[]; backPath: string }) {
  return (
    <ul className="list">
      {requests.map((r) => {
        const label = r.nickname ? `${r.name}（${r.nickname}）` : r.name;
        return (
          <li key={`${r.race_id}-${r.player_id}`} className="row between">
            <div className="person grow">
              <Avatar name={label} />
              <div className="who">
                <div className="name">{label}</div>
                <div className="sub">
                  申請加入 <b style={{ color: "var(--ink)" }}>{r.race_name}</b> · {formatInstant(r.requested_at)}
                  {r.line_display_name && ` · LINE：${r.line_display_name}`}
                </div>
              </div>
            </div>
            <div className="row nowrap">
              <form action={decideJoin.bind(null, r.race_id, r.player_id, false)}>
                <input type="hidden" name="back" value={backPath} />
                <button type="submit" className="sm ghost"><Icon name="x" size={15} /> 婉拒</button>
              </form>
              <form action={decideJoin.bind(null, r.race_id, r.player_id, true)}>
                <input type="hidden" name="back" value={backPath} />
                <button type="submit" className="sm success"><Icon name="check" size={15} /> 核准</button>
              </form>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
