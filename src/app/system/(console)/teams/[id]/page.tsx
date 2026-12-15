import Link from "next/link";
import { notFound } from "next/navigation";
import { FlashMessage, PageHead, type Flash } from "@/app/admin/shared";
import { ConfirmButton } from "@/app/admin/ui";
import { listTeamApplications } from "@/lib/accounts";
import { formatInstant } from "@/lib/dates";
import { playerLabel, sql } from "@/lib/db";
import { listMembers } from "@/lib/members";
import { getTeamProfile, listOfficers, ROLE_LABEL, VENUE_ADDRESS_MAX, VENUE_NAME_MAX } from "@/lib/officers";
import { requireSystemAdmin } from "@/lib/system";
import { RICH_MENU_ITEMS, teamRichMenuStatus } from "@/lib/richmenu";
import { countUnfinishedMatches } from "@/lib/team-admin";
import { getLineChannel, getTeam, PASSWORD_MIN, TEAM_NAME_MAX } from "@/lib/teams";
import { applyTeamRichMenuAction, disableTeamAction, enableTeamAction, resetTeamPasswordAction, updateTeamAction } from "../../../actions";

export const dynamic = "force-dynamic";

export default async function SystemTeamPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Flash> }) {
  await requireSystemAdmin();
  const { id } = await params;
  const flash = await searchParams;
  const team = await getTeam(id);
  if (!team) notFound();
  const [members, lines, pending, races, channel, menu, profile, officers, unfinished] = await Promise.all([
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
    countUnfinishedMatches(team.id),
  ]);
  const line = new Map(lines.map((l) => [l.id, l]));

  return (
    <>
      <PageHead crumb={<Link href="/system">總覽</Link>} title={<>{team.name} {team.disabled_at && <span className="badge error">已停用</span>}</>} subtitle={`登入帳號 ${team.login}・隊伍 ID ${team.id}`} />
      <FlashMessage flash={flash} />
      {team.disabled_at && (
        <div className="alert warn">
          <span>這個隊伍已於 {formatInstant(team.disabled_at)} 停用：不能登入、不發送 LINE 通知，也不會排進新的賽程。資料都保留，可以在本頁最下方恢復。</span>
        </div>
      )}

      <div className="grid grid-2">
        <section className="card">
          <div className="card-head"><h2>隊伍資料</h2></div>
          <form action={updateTeamAction.bind(null, team.id)}>
            <div className="card-body stack">
              <label className="field"><span>隊伍名稱</span><input type="text" name="name" defaultValue={team.name} required maxLength={TEAM_NAME_MAX} /></label>
              <label className="field">
                <span>登入帳號（3～32 個英數字，可含 _ . -）</span>
                <input type="text" name="login" defaultValue={team.login} required minLength={3} maxLength={32} autoComplete="off" autoCapitalize="none" spellCheck={false} />
                <small>不分大小寫。修改後該隊下次登入要用新帳號。</small>
              </label>
              <label className="field"><span>主店店名</span><input type="text" name="venue_name" defaultValue={profile.venue_name} maxLength={VENUE_NAME_MAX} /></label>
              <label className="field"><span>主店地址</span><input type="text" name="venue_address" defaultValue={profile.venue_address} maxLength={VENUE_ADDRESS_MAX} /></label>
            </div>
            <div className="card-foot"><button type="submit" className="primary">儲存隊伍資料</button></div>
          </form>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>變更密碼</h2>
              <p>隊伍忘記密碼時使用，不需要舊密碼。變更後該隊所有裝置都要重新登入。</p>
            </div>
          </div>
          <form action={resetTeamPasswordAction.bind(null, team.id)}>
            <div className="card-body stack">
              <label className="field"><span>新密碼（至少 {PASSWORD_MIN} 個字元，區分大小寫）</span><input type="password" name="password" required minLength={PASSWORD_MIN} autoComplete="new-password" /></label>
              <label className="field"><span>再輸入一次新密碼</span><input type="password" name="confirm" required minLength={PASSWORD_MIN} autoComplete="new-password" /></label>
            </div>
            <div className="card-foot"><button type="submit" className="primary">變更密碼</button></div>
          </form>
        </section>
      </div>

      <section className="card">
        <div className="card-head"><h2>隊長</h2></div>
        <div className="card-body stack">
          {officers.length === 0 && <div><span className="badge pending">尚未設定隊長</span></div>}
          {officers.map((o) => (
            <div key={o.role}>{ROLE_LABEL[o.role]}：<b>{o.label}</b> {!o.reachable && <span className="badge error">收不到 LINE 通知</span>}</div>
          ))}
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

      <section className="card danger-zone">
        <div className="card-head">
          <div>
            <h2>{team.disabled_at ? "恢復隊伍" : "刪除隊伍（停用）"}</h2>
            <p>
              {team.disabled_at
                ? "恢復後可以用原本的帳號密碼登入，隊員、聯賽與 LINE 設定都和停用前相同。停用期間已改申請別隊的隊員不會回來。"
                : "刪除就是停用：隊伍不能登入、官方帳號不回覆也不發通知、玩家選隊時看不到，待確認的入隊申請會婉拒。隊員與歷史賽事都保留，之後可以恢復。"}
            </p>
          </div>
        </div>
        {!team.disabled_at && unfinished > 0 && (
          <div className="card-body">
            <div className="alert warn"><span>這一隊在開賽中的聯賽還有 {unfinished} 場未完成。賽程已固定，停用後這些賽事會留在賽程上但無法進行，聯賽需要由你手動完賽。</span></div>
          </div>
        )}
        <div className="card-foot">
          {team.disabled_at ? (
            <form action={enableTeamAction.bind(null, team.id)}><button type="submit" className="primary">恢復隊伍</button></form>
          ) : (
            <form action={disableTeamAction.bind(null, team.id)}>
              <ConfirmButton className="danger" message={`確定要停用「${team.name}」嗎？${unfinished > 0 ? `還有 ${unfinished} 場未完成的賽事將無法進行。` : ""}該隊會立即被登出，之後可以恢復。`}>停用隊伍</ConfirmButton>
            </form>
          )}
        </div>
      </section>
    </>
  );
}
