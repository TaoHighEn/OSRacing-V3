import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { requireAdmin } from "@/lib/auth";
import { formatInstant } from "@/lib/dates";
import { playerLabel, sql, type Player } from "@/lib/db";
import { createPlayer } from "../actions";
import { Empty, FlashMessage, PageHead, type Flash } from "../shared";

export const dynamic = "force-dynamic";

function LineBadge({ player }: { player: Player & { account_id: string | null } }) {
  if (!player.line_user_id && player.account_id) return <span className="badge pending">已核准・等待綁定</span>;
  if (!player.line_user_id) return <span className="badge no">未綁定 LINE</span>;
  if (!player.line_followed) return <span className="badge error">已封鎖 Bot</span>;
  return <span className="badge line">LINE 已綁定</span>;
}

export default async function PlayersPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  const [players, races] = await Promise.all([
    sql<(Player & { account_id: string | null; race_names: string[]; pending_names: string[] })[]>`
      SELECT p.account_id, p.id, p.team_id, p.name, p.nickname, p.note, p.level, p.line_user_id, p.line_display_name, p.line_followed, p.registered_at,
        ARRAY(SELECT r.name FROM race_players rp JOIN races r ON r.id = rp.race_id
              WHERE rp.player_id = p.id ORDER BY r.id) AS race_names,
        ARRAY(SELECT r.name FROM race_join_requests jr JOIN races r ON r.id = jr.race_id
              WHERE jr.player_id = p.id AND jr.status = 'pending' ORDER BY r.id) AS pending_names
      FROM players p WHERE p.team_id = ${team.id} ORDER BY (p.line_user_id IS NULL), p.name, p.id`,
    sql<{ id: string; name: string }[]>`SELECT id, name FROM races WHERE team_id = ${team.id} ORDER BY id`,
  ]);

  return (
    <>
      <PageHead title="成員" subtitle="玩家在「飛鏢聯賽管理員」註冊並申請入隊，核准後加入本隊官方帳號好友即自動綁定。沒有自動綁定的，可在成員頁手動綁定。" />
      <FlashMessage flash={flash} />

      <section className="card">
        {players.length === 0 ? (
          <Empty icon="users">還沒有成員。請隊友加入「飛鏢聯賽管理員」註冊並選擇本隊。</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table stack-sm">
              <thead>
                <tr><th>成員</th><th>等級</th><th>LINE</th><th>聯賽</th><th>綁定時間</th></tr>
              </thead>
              <tbody>
                {players.map((p) => (
                  <tr key={p.id} className="link-row">
                    <td data-label="成員">
                      <Link href={`/admin/players/${p.id}`} className="person" style={{ color: "inherit", textDecoration: "none" }}>
                        <Avatar name={playerLabel(p)} />
                        <div className="who">
                          <div className="name">{p.name}</div>
                          <div className="sub">{p.nickname ? `綽號：${p.nickname}` : "未填綽號"}</div>
                        </div>
                      </Link>
                    </td>
                    <td data-label="等級">{p.level || <span className="faint">—</span>}</td>
                    <td data-label="LINE">
                      <LineBadge player={p} />
                      {p.line_display_name && <div className="faint">{p.line_display_name}</div>}
                    </td>
                    <td data-label="聯賽">
                      <div className="row">
                        {p.race_names.map((n) => <span key={n} className="badge brand">{n}</span>)}
                        {p.pending_names.map((n) => <span key={n} className="badge pending">⏳ {n}</span>)}
                        {p.race_names.length + p.pending_names.length === 0 && <span className="faint">—</span>}
                      </div>
                    </td>
                    <td data-label="綁定時間" className="faint">{p.registered_at ? formatInstant(p.registered_at) : "後台建立"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-body">
          <details className="disclosure">
            <summary><Icon name="plus" size={15} /> 手動新增成員（不經 LINE，收不到通知）</summary>
            <form action={createPlayer}>
              <div className="fields">
                <label className="field"><span>姓名</span><input type="text" name="name" required maxLength={20} /></label>
                <label className="field"><span>綽號</span><input type="text" name="nickname" maxLength={20} /></label>
                <label className="field"><span>等級</span><input type="text" name="level" maxLength={20} /></label>
              </div>
              <label className="field"><span>備註（會顯示在 LINE 成員介紹）</span><input type="text" name="note" maxLength={60} /></label>
              {races.length > 0 && (
                <fieldset>
                  <legend>加入聯賽</legend>
                  <div className="chips">
                    {races.map((race) => (
                      <label className="chip" key={race.id}>
                        <input type="checkbox" name="race_ids" value={race.id} />
                        {race.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <button className="primary" type="submit">新增</button>
            </form>
          </details>
        </div>
      </section>
    </>
  );
}
