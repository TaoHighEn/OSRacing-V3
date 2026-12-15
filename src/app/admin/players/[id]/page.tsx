import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { requireAdmin } from "@/lib/auth";
import { formatDate, formatInstant } from "@/lib/dates";
import { playerLabel, sql, type Player } from "@/lib/db";
import { listUnboundFriends } from "@/lib/accounts";
import { describeSource } from "@/lib/ratings/refresh";
import { deletePlayer, removeMember, unbindPlayerAction, updatePlayer } from "../../actions";
import { BindForm } from "../../bind-form";
import { FlashMessage, PageHead, type Flash } from "../../shared";
import { ConfirmButton } from "../../ui";

export const dynamic = "force-dynamic";

export default async function PlayerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Flash>;
}) {
  const team = await requireAdmin();
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const flash = await searchParams;

  const [player] = await sql<Player[]>`
    SELECT id, team_id, name, nickname, note, level, line_user_id, line_display_name, line_followed, registered_at
    FROM players WHERE id = ${id} AND team_id = ${team.id}`;
  if (!player) notFound();

  const [membership] = await sql<{ decided_at: Date | null; line_display_name: string }[]>`
    SELECT a.decided_at, ac.line_display_name FROM team_applications a JOIN accounts ac ON ac.id = a.account_id
    WHERE a.player_id = ${id} AND a.team_id = ${team.id} AND a.status = 'approved'`;

  const [leveled] = await sql<{ level_updated_at: Date | null; level_source: string; lookup_status: string | null; lookup_note: string | null }[]>`
    SELECT p.level_updated_at, p.level_source, r.status AS lookup_status, r.note AS lookup_note
    FROM players p LEFT JOIN player_ratings r ON r.player_id = p.id WHERE p.id = ${id}`;

  const [races, history, friends] = await Promise.all([
    sql<{ id: string; name: string; bound: boolean; request: string | null }[]>`
      SELECT r.id, r.name,
        EXISTS (SELECT 1 FROM race_players rp WHERE rp.race_id = r.id AND rp.player_id = ${id}) AS bound,
        (SELECT status FROM race_join_requests jr WHERE jr.race_id = r.id AND jr.player_id = ${id}) AS request
      FROM races r WHERE r.team_id = ${team.id} ORDER BY r.id`,
    sql<{ race: string; event_date: string; status: "yes" | "no"; updated_at: Date }[]>`
      SELECT COALESCE(r.name, e.roster->>'race_name', '') AS race, e.event_date::text AS event_date, en.status, en.updated_at
      FROM entries en JOIN race_events e ON e.id = en.event_id LEFT JOIN races r ON r.id = e.race_id
      WHERE en.player_id = ${id} ORDER BY e.event_date DESC LIMIT 10`,
    player.line_user_id ? Promise.resolve([]) : listUnboundFriends(team.id),
  ]);

  return (
    <>
      <PageHead
        crumb={<Link href="/admin/players">成員</Link>}
        title={
          <span className="person">
            <Avatar name={playerLabel(player)} />
            <span>{player.name}{player.nickname && <span className="muted" style={{ fontSize: "1rem" }}>（{player.nickname}）</span>}</span>
          </span>
        }
      />
      <FlashMessage flash={flash} />

      <div className="grid grid-main">
        <div>
          <section className="card">
            <div className="card-head"><h2>基本資料</h2></div>
            <div className="card-body">
              <form action={updatePlayer.bind(null, id)}>
                <div className="fields">
                  <label className="field"><span>姓名</span><input type="text" name="name" required maxLength={20} defaultValue={player.name} /></label>
                  <label className="field"><span>綽號</span><input type="text" name="nickname" maxLength={20} defaultValue={player.nickname} /></label>
                  <label className="field">
                    <span>等級</span>
                    <input type="text" name="level" maxLength={20} defaultValue={player.level} placeholder="例如：Rt.8、BB" />
                    <small>
                      系統會以真實姓名自動查詢鳳凰 General Rating（查不到時用 pdarts 補），查不到才需要手動填。會顯示在 LINE 成員介紹。
                      {player.level && ` 來源：${describeSource(leveled?.level_source ?? "manual")}。`}
                      {leveled?.lookup_status && leveled.lookup_status !== "found" && ` 自動查詢：${leveled.lookup_note}。`}
                      {leveled?.level_updated_at && ` 上次更新：${formatInstant(leveled.level_updated_at)}`}
                    </small>
                  </label>
                </div>
                <label className="field"><span>備註（會顯示在 LINE 成員介紹）</span><input type="text" name="note" defaultValue={player.note} /></label>
                {races.length > 0 && (
                  <fieldset>
                    <legend>所屬聯賽</legend>
                    <div className="chips">
                      {races.map((race) => (
                        <label className="chip" key={race.id}>
                          <input type="checkbox" name="race_ids" value={race.id} defaultChecked={race.bound} />
                          {race.name}
                          {!race.bound && race.request === "pending" && <span className="badge pending">申請中</span>}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                <button className="primary" type="submit">儲存</button>
              </form>
            </div>
          </section>

          <section className="card">
            <div className="card-head"><h2>最近回覆</h2></div>
            {history.length === 0 ? (
              <div className="empty">還沒有回覆紀錄</div>
            ) : (
              <ul className="list compact">
                {history.map((h, i) => (
                  <li key={i} className="row between">
                    <span><b>{h.race}</b> <span className="muted">{formatDate(h.event_date)}</span></span>
                    <span className={`badge ${h.status === "yes" ? "yes" : "no"}`}>{h.status === "yes" ? "參加" : "不參加"}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div>
          <section className="card">
            <div className="card-head"><h2>LINE 帳號</h2></div>
            <div className="card-body">
              {player.line_user_id ? (
                <div className="stack">
                  <div>
                    {player.line_followed ? <span className="badge line">已綁定・可接收通知</span> : <span className="badge error">已封鎖 Bot・收不到通知</span>}
                  </div>
                  {player.line_display_name && <div className="muted">LINE 名稱：{player.line_display_name}</div>}
                  {player.registered_at && <div className="muted">綁定時間：{formatInstant(player.registered_at)}</div>}
                  <div className="faint mono break">{player.line_user_id}</div>
                </div>
              ) : (
                <div className="stack">
                  <div><span className="badge pending">{membership ? "已核准・等待綁定" : "未綁定 LINE"}</span></div>
                  <div className="muted">
                    {membership
                      ? "對方加入本隊官方帳號好友時系統會自動綁定。沒有自動綁定時，從本隊官方帳號的好友中選擇他："
                      : "這位成員還沒有綁定 LINE，收不到比賽通知。請本人加入本隊官方帳號好友後，從下方選擇："}
                  </div>
                  <BindForm playerId={id} playerName={player.name} lineName={membership?.line_display_name ?? player.line_display_name} friends={friends} back={`/admin/players/${id}`} />
                </div>
              )}
            </div>
            {player.line_user_id && (
              <div className="card-foot">
                <form action={unbindPlayerAction.bind(null, id)}>
                  <ConfirmButton className="sm ghost" message={`確定解除「${player.name}」的 LINE 綁定嗎？解除後收不到比賽通知，可以再重新綁定。`}>解除綁定（綁錯人時使用）</ConfirmButton>
                </form>
              </div>
            )}
          </section>

          {membership && (
            <section className="card danger-zone">
              <div className="card-head">
                <div>
                  <h2>移出隊伍</h2>
                  <p>本隊是這位成員的主隊{membership.decided_at ? `（${formatInstant(membership.decided_at)} 核准）` : ""}。移出後會退出所有聯賽、與 LINE 脫鉤，出賽紀錄保留；對方可以改申請其他隊伍。</p>
                </div>
              </div>
              <div className="card-foot">
                <form action={removeMember.bind(null, id)}>
                  <ConfirmButton className="danger" message={`確定要把「${player.name}」移出隊伍嗎？`}>移出隊伍</ConfirmButton>
                </form>
              </div>
            </section>
          )}

          <section className="card danger-zone">
            <div className="card-head">
              <div>
                <h2>刪除成員</h2>
                <p>會一併刪除聯賽關係、申請與回覆紀錄。已封存的名單不受影響。</p>
              </div>
            </div>
            <div className="card-foot">
              <form action={deletePlayer.bind(null, id)}>
                <ConfirmButton className="danger" message={`確定要刪除「${player.name}」嗎？`}>刪除成員</ConfirmButton>
              </form>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
