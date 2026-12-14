import Link from "next/link";
import { notFound } from "next/navigation";
import { FlashMessage, PageHead, type Flash } from "@/app/admin/shared";
import { ConfirmButton } from "@/app/admin/ui";
import { listTeamApplications } from "@/lib/accounts";
import { formatInstant } from "@/lib/dates";
import { playerLabel, sql } from "@/lib/db";
import { listMembers } from "@/lib/members";
import { getTeamProfile, listOfficers, ROLE_LABEL } from "@/lib/officers";
import { requireSystemAdmin } from "@/lib/system";
import { RICH_MENU_ITEMS, teamRichMenuStatus } from "@/lib/richmenu";
import { getLineChannel, getTeam } from "@/lib/teams";
import { applyTeamRichMenuAction } from "../../../actions";

export const dynamic = "force-dynamic";

export default async function SystemTeamPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Flash> }) {
  await requireSystemAdmin();
  const { id } = await params;
  const flash = await searchParams;
  const team = await getTeam(id);
  if (!team) notFound();
  const [members, lines, pending, races, channel, menu, profile, officers] = await Promise.all([
    listMembers(team.id),
    sql<{ id: string; line_user_id: string | null; line_followed: boolean; account_id: string | null }[]>`
      SELECT id, line_user_id, line_followed, account_id FROM players WHERE team_id = ${team.id}`,
    listTeamApplications(team.id, ["pending"]),
    sql<{ id: string; name: string; active: boolean; members: number }[]>`
      SELECT r.id, r.name, r.active, (SELECT count(*)::int FROM race_players rp WHERE rp.race_id = r.id) AS members
      FROM races r WHERE r.team_id = ${team.id} ORDER BY r.id`,
    getLineChannel(team.id),
    teamRichMenuStatus(team.id),
    getTeamProfile(team.id),
    listOfficers(team.id),
  ]);
  const line = new Map(lines.map((l) => [l.id, l]));

  return (
    <>
      <PageHead crumb={<Link href="/system">總覽</Link>} title={team.name} subtitle={`登入帳號 ${team.login}・隊伍 ID ${team.id}`} />
      <FlashMessage flash={flash} />

      <section className="card">
        <div className="card-head"><h2>隊長與主店</h2></div>
        <div className="card-body stack">
          {officers.length === 0 && <div><span className="badge pending">尚未設定隊長</span></div>}
          {officers.map((o) => (
            <div key={o.role}>{ROLE_LABEL[o.role]}：<b>{o.label}</b> {!o.reachable && <span className="badge error">收不到 LINE 通知</span>}</div>
          ))}
          <div>主店：{[profile.venue_name, profile.venue_address].filter(Boolean).join("・") || <span className="faint">未填寫</span>}</div>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><h2>成員（{members.length}）</h2></div>
        <div className="table-wrap">
          <table className="table stack-sm">
            <thead><tr><th>成員</th><th>等級</th><th>LINE</th><th>入隊方式</th><th>聯賽</th><th>出賽</th></tr></thead>
            <tbody>
              {members.map((m) => {
                const l = line.get(m.id);
                return (
                  <tr key={m.id}>
                    <td data-label="成員"><b>{playerLabel(m)}</b>{m.note && <div className="faint">{m.note}</div>}</td>
                    <td data-label="等級">{m.level || <span className="faint">—</span>}</td>
                    <td data-label="LINE">
                      {l?.line_user_id
                        ? l.line_followed ? <span className="badge line">已綁定</span> : <span className="badge error">已封鎖</span>
                        : l?.account_id ? <span className="badge pending">等待綁定</span> : <span className="badge no">未綁定</span>}
                    </td>
                    <td data-label="入隊方式" className="faint">{l?.account_id ? "入隊申請" : "舊資料／直接註冊"}</td>
                    <td data-label="聯賽">{m.leagues.join("、") || <span className="faint">—</span>}</td>
                    <td data-label="出賽">{m.attended}{m.last_attended && <span className="faint">（最近 {m.last_attended}）</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-2">
        <section className="card">
          <div className="card-head"><h2>待確認入隊申請（{pending.length}）</h2></div>
          {pending.length === 0 ? <div className="empty">沒有</div> : (
            <ul className="list compact">
              {pending.map((a) => (
                <li key={a.id} className="row between"><b>{playerLabel(a)}</b><span className="faint">{formatInstant(a.requested_at)}</span></li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <div className="card-head"><h2>聯賽（{races.length}）</h2></div>
          {races.length === 0 ? <div className="empty">沒有</div> : (
            <ul className="list compact">
              {races.map((r) => (
                <li key={r.id} className="row between">
                  <span><b>{r.name}</b> {!r.active && <span className="badge no">停用</span>}</span>
                  <span className="faint">{r.members} 位成員</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>圖文選單（常駐按鈕）</h2>
            <p>這個隊伍自己的 LINE 官方帳號的選單：{RICH_MENU_ITEMS.map((i) => i.label).join("、")}。設為官方帳號的預設選單，所有綁在這一隊的選手都會看到。隊伍儲存 Token、或之後收到該官方帳號的訊息時會自動套用（換了官方帳號或選單改版也會自動換新）。</p>
          </div>
          {menu.current ? <span className="badge yes">已套用最新版</span> : menu.error ? <span className="badge error">套用失敗</span> : <span className="badge pending">等待自動套用</span>}
        </div>
        <div className="card-body">
          {menu.error && <div className="alert error" style={{ marginBottom: 12 }}>上次套用失敗：{menu.error}</div>}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/richmenu?kind=team" alt="圖文選單預覽" style={{ width: "100%", borderRadius: 12, display: "block", background: "#0d1410", aspectRatio: "2500 / 843" }} />
        </div>
        <div className="card-foot">
          {channel.token ? (
            <form action={applyTeamRichMenuAction.bind(null, team.id)}>
              <ConfirmButton className="primary" message={`確定要把圖文選單套用到「${team.name}」官方帳號的所有好友嗎？`}>
                {menu.current ? "重新套用圖文選單" : "立即套用圖文選單"}
              </ConfirmButton>
            </form>
          ) : (
            <span className="muted">這個隊伍還沒在主控台設定 Channel Access Token。</span>
          )}
        </div>
      </section>
    </>
  );
}
