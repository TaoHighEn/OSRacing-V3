import { PageHead } from "@/app/admin/shared";
import { listAccounts, listAllApplications } from "@/lib/accounts";
import { formatInstant } from "@/lib/dates";
import { playerLabel } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/system";

export const dynamic = "force-dynamic";

const STATUS: Record<string, [string, string]> = {
  pending: ["等待確認", "pending"],
  approved: ["已加入", "yes"],
  rejected: ["被婉拒", "no"],
  cancelled: ["已撤回", "no"],
  removed: ["已移出", "no"],
};

export default async function AccountsPage() {
  await requireSystemAdmin();
  const [accounts, recent] = await Promise.all([
    listAccounts(),
    listAllApplications(["approved", "rejected", "cancelled", "removed"], 30),
  ]);

  return (
    <>
      <PageHead title="玩家" subtitle="在註冊官方帳號註冊的玩家，以及目前的主隊。每個人同時只能有一個待確認或已加入的主隊。" />
      <section className="card">
        <div className="card-head"><h2>玩家（{accounts.length}）</h2></div>
        {accounts.length === 0 ? <div className="empty">還沒有玩家註冊</div> : (
          <div className="table-wrap">
            <table className="table stack-sm">
              <thead><tr><th>玩家</th><th>主隊</th><th>狀態</th><th>註冊時間</th></tr></thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id}>
                    <td data-label="玩家">
                      <b>{playerLabel(a)}</b>
                      <div className="faint">{a.line_display_name}{!a.line_followed && "・已封鎖註冊官方帳號"}</div>
                    </td>
                    <td data-label="主隊">{a.team_name ?? <span className="faint">—</span>}</td>
                    <td data-label="狀態">
                      {a.status ? <span className={`badge ${STATUS[a.status][1]}`}>{STATUS[a.status][0]}</span> : <span className="faint">尚未申請</span>}
                      {a.status === "approved" && !a.bound && <span className="badge pending" style={{ marginLeft: 6 }}>等待綁定</span>}
                    </td>
                    <td data-label="註冊時間" className="faint">{formatInstant(a.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="card">
        <div className="card-head"><h2>最近處理的入隊申請</h2></div>
        {recent.length === 0 ? <div className="empty">沒有紀錄</div> : (
          <ul className="list compact">
            {recent.map((a) => (
              <li key={a.id} className="row between">
                <span><b>{playerLabel(a)}</b> <span className="muted">→ {a.team_name}</span></span>
                <span className="row nowrap">
                  <span className={`badge ${STATUS[a.status][1]}`}>{STATUS[a.status][0]}</span>
                  <span className="faint">{formatInstant(a.decided_at ?? a.requested_at)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
