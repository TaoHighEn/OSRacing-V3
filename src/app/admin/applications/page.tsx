import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { listTeamApplications, listUnboundFriends, type TeamApplication } from "@/lib/accounts";
import { requireAdmin } from "@/lib/auth";
import { formatInstant } from "@/lib/dates";
import { playerLabel } from "@/lib/db";
import { getSystemChannel } from "@/lib/system";
import { decideTeamApplication } from "../actions";
import { BindForm } from "../bind-form";
import { Empty, FlashMessage, PageHead, type Flash } from "../shared";

export const dynamic = "force-dynamic";

const ENDED: Record<string, [string, string]> = {
  rejected: ["已婉拒", "no"],
  cancelled: ["對方撤回", "no"],
  removed: ["已移出", "no"],
};

function Who({ a, sub }: { a: TeamApplication; sub: string }) {
  return (
    <div className="person grow">
      <Avatar name={playerLabel(a)} />
      <div className="who">
        <div className="name">{playerLabel(a)}</div>
        <div className="sub">{sub}{a.line_display_name && ` · LINE：${a.line_display_name}`}</div>
      </div>
    </div>
  );
}

export default async function ApplicationsPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  const [pending, members, ended, register, friends] = await Promise.all([
    listTeamApplications(team.id, ["pending"]),
    listTeamApplications(team.id, ["approved"]),
    listTeamApplications(team.id, ["rejected", "cancelled", "removed"], 30),
    getSystemChannel("register"),
    listUnboundFriends(team.id),
  ]);
  const unbound = members.filter((a) => !a.bound);

  return (
    <>
      <PageHead
        title="入隊申請"
        subtitle="玩家在「飛鏢聯賽管理員」註冊並選擇主隊後送出申請。核准後，飛鏢聯賽管理員會把本隊官方帳號傳給對方；對方加入好友時系統自動綁定。每個人只能有一個主隊。"
      />
      <FlashMessage flash={flash} />
      {!register.secret && (
        <div className="alert warn">系統官方帳號（飛鏢聯賽管理員）還沒設定，玩家目前無法註冊與申請入隊，請聯絡系統管理員。</div>
      )}

      <section className="card">
        <div className="card-head"><h2>待確認（{pending.length}）</h2></div>
        {pending.length === 0 ? (
          <Empty icon="inbox">沒有待確認的入隊申請</Empty>
        ) : (
          <ul className="list">
            {pending.map((a) => (
              <li key={a.id} className="row between">
                <Who a={a} sub={`申請時間 ${formatInstant(a.requested_at)}`} />
                <div className="row nowrap">
                  <form action={decideTeamApplication.bind(null, a.id, false)}>
                    <button type="submit" className="sm ghost"><Icon name="x" size={15} /> 婉拒</button>
                  </form>
                  <form action={decideTeamApplication.bind(null, a.id, true)}>
                    <button type="submit" className="sm success"><Icon name="check" size={15} /> 核准</button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>已核准、尚未綁定 LINE（{unbound.length}）</h2>
            <p>對方加入本隊官方帳號好友時，系統會用 LINE 名稱自動綁定。沒有自動綁定（改過 LINE 名稱、同名、還沒加好友）時，請從本隊官方帳號的好友中選擇對應的人。</p>
          </div>
        </div>
        {unbound.length === 0 ? (
          <Empty icon="check">沒有等待綁定的隊員</Empty>
        ) : (
          <ul className="list">
            {unbound.map((a) => (
              <li key={a.id} className="row between">
                <Who a={a} sub={`核准於 ${a.decided_at ? formatInstant(a.decided_at) : "—"}`} />
                <div className="row nowrap">
                  {a.player_id && (
                    <BindForm playerId={a.player_id} playerName={a.name} lineName={a.line_display_name} friends={friends} back="/admin/applications" />
                  )}
                  {a.player_id && <Link className="button sm ghost" href={`/admin/players/${a.player_id}`}>成員資料</Link>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="card-head"><h2>最近結束的申請</h2></div>
        {ended.length === 0 ? (
          <Empty icon="list">還沒有紀錄</Empty>
        ) : (
          <ul className="list compact">
            {ended.map((a) => (
              <li key={a.id} className="row between">
                <Who a={a} sub={formatInstant(a.decided_at ?? a.requested_at)} />
                <span className={`badge ${ENDED[a.status][1]}`}>{ENDED[a.status][0]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
