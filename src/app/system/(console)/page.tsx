import Link from "next/link";
import { FlashMessage, PageHead, type Flash } from "@/app/admin/shared";
import { listAllApplications, listTeamOverview } from "@/lib/accounts";
import { formatInstant } from "@/lib/dates";
import { playerLabel } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/system";

export const dynamic = "force-dynamic";

export default async function SystemHome({ searchParams }: { searchParams: Promise<Flash> }) {
  await requireSystemAdmin();
  const flash = await searchParams;
  const [teams, pending] = await Promise.all([listTeamOverview(), listAllApplications(["pending"], 50)]);
  const enabled = teams.filter((t) => !t.disabled_at);
  const totals = enabled.reduce((s, t) => ({ members: s.members + t.bound, pending: s.pending + t.pending_applications }), { members: 0, pending: 0 });

  return (
    <>
      <PageHead title="總覽" subtitle="所有隊伍的狀況。入隊申請由各隊隊長在 LINE 或主控台確認。" />
      <FlashMessage flash={flash} />
      <div className="grid grid-3">
        <div className="stat"><span className="label">隊伍</span><span className="value">{enabled.length}</span>{enabled.length < teams.length && <span className="faint">另有 {teams.length - enabled.length} 隊停用</span>}</div>
        <div className="stat"><span className="label">已綁定 LINE 的隊員</span><span className="value">{totals.members}</span></div>
        <div className="stat"><span className="label">待確認入隊申請</span><span className="value">{totals.pending}</span></div>
      </div>

      <section className="card">
        <div className="card-head"><h2>隊伍</h2></div>
        <div className="table-wrap">
          <table className="table stack-sm">
            <thead>
              <tr><th>隊伍</th><th>帳號</th><th>成員（已綁定 / 全部）</th><th>啟用中聯賽</th><th>待確認</th><th>LINE</th><th>建立時間</th></tr>
            </thead>
            <tbody>
              {teams.map((t) => (
                <tr key={t.id} className="link-row">
                  <td data-label="隊伍"><Link href={`/system/teams/${t.id}`}><b>{t.name}</b></Link> {t.disabled_at && <span className="badge error">已停用</span>}</td>
                  <td data-label="帳號" className="mono">{t.login}</td>
                  <td data-label="成員（已綁定 / 全部）">{t.bound} / {t.members}</td>
                  <td data-label="啟用中聯賽">{t.races}</td>
                  <td data-label="待確認">{t.pending_applications ? <span className="badge pending">{t.pending_applications}</span> : <span className="faint">—</span>}</td>
                  <td data-label="LINE">{t.line_configured ? <span className="badge yes">已設定</span> : <span className="badge no">未設定</span>}</td>
                  <td data-label="建立時間" className="faint">{formatInstant(t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><h2>待確認的入隊申請（{pending.length}）</h2></div>
        {pending.length === 0 ? (
          <div className="empty">目前沒有待確認的申請</div>
        ) : (
          <ul className="list compact">
            {pending.map((a) => (
              <li key={a.id} className="row between">
                <span><b>{playerLabel(a)}</b> <span className="muted">→ {a.team_name}</span></span>
                <span className="faint">{formatInstant(a.requested_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
