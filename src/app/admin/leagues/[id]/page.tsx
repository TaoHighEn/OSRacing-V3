import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icons";
import { requireAdmin } from "@/lib/auth";
import { formatWeekdays } from "@/lib/dates";
import { canDelete, getLeague, listItems, listLeagueTeams } from "@/lib/leagues";
import {
  addItemAction,
  deleteItemAction,
  deleteLeagueAction,
  joinLeagueAction,
  moveItemAction,
  updateItemAction,
  updateLeagueAction,
} from "../../actions";
import { Empty, FlashMessage, LeagueFields, PageHead, type Flash } from "../../shared";
import { ConfirmButton } from "../../ui";

export const dynamic = "force-dynamic";

export default async function LeaguePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Flash>;
}) {
  const team = await requireAdmin();
  const { id } = await params;
  const league = await getLeague(id);
  if (!league) notFound();
  const flash = await searchParams;

  const [items, teams] = await Promise.all([listItems(id), listLeagueTeams(id)]);
  const mine = teams.find((t) => t.team_id === team.id);
  const deletable = canDelete(league, team.id);

  return (
    <>
      <PageHead
        crumb={<Link href="/admin/races">聯賽</Link>}
        title={league.name}
        subtitle={`${formatWeekdays(league.weekdays)} ${league.start_time} 開賽${league.note ? `・${league.note}` : ""}・建立者：${league.creator_name ?? "—"}`}
        actions={
          mine ? (
            <Link className="button" href={`/admin/races/${mine.race_id}`}>本隊的登記與出賽安排</Link>
          ) : (
            <form action={joinLeagueAction.bind(null, id)}>
              <button className="primary" type="submit">本隊參加</button>
            </form>
          )
        }
      />
      <FlashMessage flash={flash} />
      <div className="alert" style={{ marginBottom: 16 }}>
        這裡的聯賽資訊與比賽項目由所有參加的隊伍共用，任何隊伍修改都會一起生效。登記時間與輪空日由各隊在自己的聯賽頁設定。
      </div>

      <div className="grid grid-main">
        <div>
          <section className="card">
            <div className="card-head">
              <div>
                <h2>比賽項目（{items.length}）</h2>
                <p>每個比賽日，各隊為每個項目排定上場人員。{deletable ? "" : "刪除項目只限建立聯賽的隊伍。"}</p>
              </div>
            </div>
            {items.length === 0 ? (
              <Empty icon="🎯">還沒有比賽項目，請在下方新增。</Empty>
            ) : (
              <ul className="list compact">
                {items.map((item, i) => (
                  <li key={item.id} className="row between nowrap">
                    <form action={updateItemAction.bind(null, id, item.id)} className="row grow nowrap">
                      <span className="faint" style={{ width: 22 }}>{i + 1}.</span>
                      <input type="text" name="item_name" required maxLength={30} defaultValue={item.name} className="grow" />
                      <select name="slots" defaultValue={item.slots} aria-label="上場人數">
                        {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} 人</option>)}
                      </select>
                      <button type="submit" className="sm">儲存</button>
                    </form>
                    <div className="row nowrap">
                      <form action={moveItemAction.bind(null, id, item.id, -1)}>
                        <button type="submit" className="sm ghost" disabled={i === 0} aria-label="上移">↑</button>
                      </form>
                      <form action={moveItemAction.bind(null, id, item.id, 1)}>
                        <button type="submit" className="sm ghost" disabled={i === items.length - 1} aria-label="下移">↓</button>
                      </form>
                      {deletable && (
                        <form action={deleteItemAction.bind(null, id, item.id)}>
                          <ConfirmButton className="sm ghost" message={`確定要刪除「${item.name}」嗎？所有隊伍已排的人員會一併移除。`}>刪除</ConfirmButton>
                        </form>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="card-foot">
              <form action={addItemAction.bind(null, id)} className="row grow nowrap">
                <input type="text" name="item_name" required maxLength={30} placeholder="項目名稱，例如：501 單打" className="grow" />
                <select name="slots" defaultValue={1} aria-label="上場人數">
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} 人</option>)}
                </select>
                <button className="primary" type="submit"><Icon name="plus" size={15} /> 新增項目</button>
              </form>
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>聯賽資訊</h2>
                <p>修改開賽時間會套用到各隊尚未截止的場次。</p>
              </div>
            </div>
            <div className="card-body">
              <form action={updateLeagueAction.bind(null, id)}>
                <LeagueFields league={league} />
                <button className="primary" type="submit">儲存聯賽資訊</button>
              </form>
            </div>
          </section>
        </div>

        <div>
          <section className="card">
            <div className="card-head"><h2>參加隊伍（{teams.length}）</h2></div>
            {teams.length === 0 ? (
              <div className="card-body faint">沒有隊伍參加</div>
            ) : (
              <ul className="list compact">
                {teams.map((t) => (
                  <li key={t.race_id} className="row between">
                    <span>{t.team_name}{t.team_id === team.id && <span className="faint">（本隊）</span>}</span>
                    {t.active ? <span className="badge yes">啟用</span> : <span className="badge no">停用</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {deletable && (
            <section className="card danger-zone">
              <div className="card-head">
                <div>
                  <h2>刪除聯賽</h2>
                  <p>所有參加的隊伍都會失去這個聯賽（成員、申請、未截止的場次一併刪除；已封存的名單保留）。</p>
                </div>
              </div>
              <div className="card-foot">
                <form action={deleteLeagueAction.bind(null, id)}>
                  <ConfirmButton className="danger" message={`確定要刪除「${league.name}」嗎？${teams.length} 個參加的隊伍都會受影響。`}>刪除聯賽</ConfirmButton>
                </form>
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
