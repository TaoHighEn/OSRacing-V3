import { Avatar } from "@/components/avatar";
import { requireAdmin } from "@/lib/auth";
import { formatInstant } from "@/lib/dates";
import { sql } from "@/lib/db";
import { listPendingRequests } from "@/lib/memberships";
import { RequestsList } from "../requests-list";
import { Empty, FlashMessage, PageHead, type Flash } from "../shared";

export const dynamic = "force-dynamic";

export default async function RequestsPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  const [pending, decided] = await Promise.all([
    listPendingRequests(team.id),
    sql<{ race_name: string; label: string; status: "approved" | "rejected"; decided_at: Date; decided_by: string }[]>`
      SELECT r.name AS race_name, player_label(p.name, p.nickname) AS label, jr.status, jr.decided_at, jr.decided_by
      FROM race_join_requests jr JOIN races r ON r.id = jr.race_id JOIN players p ON p.id = jr.player_id
      WHERE r.team_id = ${team.id} AND jr.status <> 'pending' AND jr.decided_at IS NOT NULL
      ORDER BY jr.decided_at DESC LIMIT 30`,
  ]);

  return (
    <>
      <PageHead title="加入申請" subtitle="成員在 LINE Bot 申請加入聯賽時，隊長、副隊長與機器人擁有人會在本隊官方帳號收到通知，其中一人按核准或婉拒即可；這裡也可以處理。核准後才會收到該聯賽的比賽通知，結果會用 LINE 通知申請人。" />
      <FlashMessage flash={flash} />
      <section className="card">
        <div className="card-head"><h2>待審核（{pending.length}）</h2></div>
        {pending.length === 0 ? <Empty icon="inbox">沒有待審核的申請</Empty> : <RequestsList requests={pending} backPath="/admin/requests" />}
      </section>
      <section className="card">
        <div className="card-head"><h2>最近處理</h2></div>
        {decided.length === 0 ? (
          <Empty icon="list">還沒有處理紀錄</Empty>
        ) : (
          <ul className="list compact">
            {decided.map((d, i) => (
              <li key={i} className="row between">
                <div className="person grow">
                  <Avatar name={d.label} small />
                  <div className="who">
                    <div className="name">{d.label}</div>
                    <div className="sub">{d.race_name} · {formatInstant(d.decided_at)}{d.decided_by && ` · ${d.decided_by}`}</div>
                  </div>
                </div>
                <span className={`badge ${d.status === "approved" ? "yes" : "no"}`}>{d.status === "approved" ? "已核准" : "已婉拒"}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
