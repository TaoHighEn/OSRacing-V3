import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icons";
import { LeagueStatusBadge, MatchTable } from "@/components/match";
import { formatWeekdays, taipeiNow } from "@/lib/dates";
import { listStartCandidates } from "@/lib/league-lifecycle";
import { getLeague, listItems } from "@/lib/leagues";
import { formatLabel, listLeagueMatches } from "@/lib/matches";
import { SCHEDULERS } from "@/lib/schedule";
import { requireSystemAdmin } from "@/lib/system";
import { Empty, FlashMessage, LeagueFields, PageHead, type Flash } from "@/app/admin/shared";
import { ConfirmButton } from "@/app/admin/ui";
import {
  addItemSystemAction as addItemAction,
  deleteItemSystemAction as deleteItemAction,
  deleteLeagueSystemAction as deleteLeagueAction,
  finishLeagueAction,
  startLeagueAction,
  moveItemSystemAction as moveItemAction,
  updateItemSystemAction as updateItemAction,
  updateLeagueSystemAction as updateLeagueAction,
} from "../../../actions";

export const dynamic = "force-dynamic";

export default async function SystemLeaguePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Flash>;
}) {
  await requireSystemAdmin();
  const { id } = await params;
  const league = await getLeague(id);
  if (!league) notFound();
  const flash = await searchParams;

  const [items, teams, matches] = await Promise.all([listItems(id), listStartCandidates(id), listLeagueMatches(id)]);
  const pending = league.status === "pending";
  const playing = teams.filter((t) => t.active);
  const finished = matches.filter((m) => m.status === "confirmed").length;

  return (
    <>
      <PageHead
        crumb={<Link href="/system/leagues">聯賽</Link>}
        title={<>{league.name} <LeagueStatusBadge status={league.status} /></>}
        subtitle={`${formatWeekdays(league.weekdays)} ${league.start_time} 開賽${league.note ? `・${league.note}` : ""}${league.format ? `・${formatLabel(league.format)}` : ""}`}
      />
      <FlashMessage flash={flash} />
      <div className="alert info" style={{ marginBottom: 16 }}>
        {pending
          ? "待開賽：各隊可以參加或退出，比賽項目可以修改。開賽後會產生固定賽程，這些都不能再變更。"
          : `賽程已固定，比賽項目與參加隊伍不能再變更。已完成 ${finished} / ${matches.length} 場。`}
      </div>

      {pending ? (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>開賽（{playing.length} 隊）</h2>
              <p>確認參加隊伍後產生每週賽程。主客隊與對手由系統隨機決定，地點為主隊的主店地址。</p>
            </div>
          </div>
          {teams.length === 0 ? (
            <Empty icon="👥">還沒有隊伍參加。請各隊在自己的「聯賽」頁加入。</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table stack-sm">
                <thead><tr><th>隊伍</th><th>聯賽成員</th><th>收得到通知的隊長／副隊長</th><th>LINE</th><th>主店地址</th></tr></thead>
                <tbody>
                  {teams.map((t) => (
                    <tr key={t.race_id}>
                      <td data-label="隊伍"><b>{t.team_name}</b> {!t.active && <span className="badge no">停用，不排入</span>}</td>
                      <td data-label="聯賽成員">{t.members}</td>
                      <td data-label="收得到通知的隊長／副隊長">{t.officers.join("、") || <span className="badge pending">沒有</span>}</td>
                      <td data-label="LINE">{t.line_configured ? <span className="badge yes">已設定</span> : <span className="badge pending">未設定</span>}</td>
                      <td data-label="主店地址">{t.venue_address || <span className="badge pending">未填</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <form action={startLeagueAction.bind(null, id)}>
            <div className="card-body">
              <fieldset>
                <legend>賽制</legend>
                <div className="stack" style={{ gap: 10 }}>
                  {Object.entries(SCHEDULERS).map(([value, s], i) => (
                    <label key={value} className="option">
                      <input type="radio" name="format" value={value} defaultChecked={i === 0} required />
                      <span><b>{s.label}</b><small>{s.description}</small></span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="fields">
                <label className="field">
                  <span>開始日期</span>
                  <input type="date" name="start_date" required min={taipeiNow().date} defaultValue={taipeiNow().date} />
                  <small>從這天起的第一個比賽日（{formatWeekdays(league.weekdays)}）開始，每個比賽日一輪</small>
                </label>
                <label className="field">
                  <span>休賽日（可不填）</span>
                  <input type="text" name="skip_dates" placeholder="2027-01-01、2027-02-05" />
                  <small>這些日期不排賽事，順延到下一個比賽日。多個日期用逗號或空白分隔</small>
                </label>
              </div>
            </div>
            <div className="card-foot">
              <ConfirmButton className="primary" message={`確定要讓「${league.name}」開賽嗎？共 ${playing.length} 隊。開賽後賽程固定不能更換，也不能再加入隊伍或修改比賽項目。`}>
                <Icon name="flag" size={15} /> 開賽並產生賽程
              </ConfirmButton>
              {items.length === 0 && <span className="faint">請先新增比賽項目</span>}
            </div>
          </form>
        </section>
      ) : (
        <section className="card">
          <div className="card-head">
            <h2>完整賽程（{matches.length}）</h2>
            {league.status === "active" && (
              <form action={finishLeagueAction.bind(null, id)}>
                <ConfirmButton className="sm" message={`確定要提前結束「${league.name}」嗎？還有 ${matches.length - finished} 場沒完成，完賽後不能再登記。（全部完成時會自動完賽）`}>手動完賽</ConfirmButton>
              </form>
            )}
          </div>
          <MatchTable matches={matches} action={(m) => <Link className="button sm" href={`/system/matches/${m.id}`}>明細</Link>} />
        </section>
      )}

      <div className="grid grid-main">
        <div>
          <section className="card">
            <div className="card-head">
              <div>
                <h2>比賽項目（{items.length}）</h2>
                <p>每場對戰依序比這些項目，每個項目是一局，各隊為每一局排定上場人員。</p>
              </div>
            </div>
            {items.length === 0 ? (
              <Empty icon="🎯">還沒有比賽項目，請在下方新增。</Empty>
            ) : (
              <ul className="list compact">
                {items.map((item, i) => !pending ? (
                  <li key={item.id} className="row between"><span>{i + 1}. {item.name}</span><span className="faint">{item.slots} 人</span></li>
                ) : (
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
                      <form action={deleteItemAction.bind(null, id, item.id)}>
                          <ConfirmButton className="sm ghost" message={`確定要刪除「${item.name}」嗎？所有隊伍已排的人員會一併移除。`}>刪除</ConfirmButton>
                      </form>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {pending && <div className="card-foot">
              <form action={addItemAction.bind(null, id)} className="row grow nowrap">
                <input type="text" name="item_name" required maxLength={30} placeholder="項目名稱，例如：501 單打" className="grow" />
                <select name="slots" defaultValue={1} aria-label="上場人數">
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} 人</option>)}
                </select>
                <button className="primary" type="submit"><Icon name="plus" size={15} /> 新增項目</button>
              </form>
            </div>}
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>聯賽資訊</h2>
                <p>{pending ? "修改後所有參加的隊伍一起生效。" : "開賽後只能修改名稱與說明，比賽日與開賽時間不會變更。"}</p>
              </div>
            </div>
            <div className="card-body">
              <form action={updateLeagueAction.bind(null, id)}>
                <LeagueFields league={league} locked={!pending} />
                <button className="primary" type="submit">儲存聯賽資訊</button>
              </form>
            </div>
          </section>
        </div>

        <div>
          {!pending && (
            <section className="card">
              <div className="card-head"><h2>參加隊伍（{teams.length}）</h2></div>
              <ul className="list compact">
                {teams.map((t) => (
                  <li key={t.race_id}><Link href={`/system/teams/${t.team_id}`}>{t.team_name}</Link><div className="faint">📍 {t.venue_address || "未填主店地址"}</div></li>
                ))}
              </ul>
            </section>
          )}

          <section className="card danger-zone">
            <div className="card-head">
              <div>
                <h2>刪除聯賽</h2>
                <p>所有參加的隊伍都會失去這個聯賽（成員、申請、未截止的場次一併刪除；已封存的名單保留）。開賽後只要有隊伍送出排賽或登記戰績，就不能刪除。</p>
              </div>
            </div>
            <div className="card-foot">
              <form action={deleteLeagueAction.bind(null, id)}>
                <ConfirmButton className="danger" message={`確定要刪除「${league.name}」嗎？${teams.length} 個參加的隊伍都會受影響。`}>刪除聯賽</ConfirmButton>
              </form>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
