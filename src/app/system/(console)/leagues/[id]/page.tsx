import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icons";
import { LeagueStatusBadge, MatchTable } from "@/components/match";
import { formatWeekdays, taipeiNow } from "@/lib/dates";
import { listStartCandidates } from "@/lib/league-lifecycle";
import { HANDICAP_TYPE_LABEL, listGameTypes, type GameType } from "@/lib/game-types";
import { gameLabel, isZeroOne } from "@/lib/item-games";
import { ItemsForm } from "./items-form";
import { getLeagueHandicap } from "@/lib/handicap/store";
import { getLeague, listItems, type LeagueItem } from "@/lib/leagues";
import { formatLabel, listLeagueMatches } from "@/lib/matches";
import { SCHEDULERS } from "@/lib/schedule";
import { requireSystemAdmin } from "@/lib/system";
import { Empty, FlashMessage, LeagueFields, PageHead, type Flash } from "@/app/admin/shared";
import { ConfirmButton } from "@/app/admin/ui";
import {
  deleteLeagueSystemAction as deleteLeagueAction,
  finishLeagueAction,
  saveHandicapAction,
  startLeagueAction,
  saveItemsSystemAction as saveItemsAction,
  updateLeagueSystemAction as updateLeagueAction,
} from "../../../actions";

export const dynamic = "force-dynamic";

/** 唯讀的場次摘要，例如「701（雪分）PPD／Cricket MPR／加賽 Cricket MPR」。 */
function itemGamesText(item: LeagueItem, gameOf: (id: string | null) => GameType | undefined): string {
  return item.games
    .map((g) => `${g.game_no === 3 ? "加賽 " : ""}${gameLabel(g)} ${gameOf(g.game_type_id) ? HANDICAP_TYPE_LABEL[gameOf(g.game_type_id)!.handicap_type] : ""}`.trim())
    .join("／");
}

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

  const [items, teams, matches, games, handicap] = await Promise.all([
    listItems(id), listStartCandidates(id), listLeagueMatches(id), listGameTypes(), getLeagueHandicap(id),
  ]);
  const gameOf = (gameTypeId: string | null) => games.find((g) => g.id === gameTypeId);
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
            <Empty icon="users">還沒有隊伍參加。請各隊在自己的「聯賽」頁加入。</Empty>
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
              <ConfirmButton className="primary" message={`確定要讓「${league.name}」開賽嗎？共 ${playing.length} 隊。開賽後賽程固定不能更換，也不能再加入隊伍或修改比賽項目；並會透過各隊 LINE 通知隊長、副隊長。`}>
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
                <p>每場對戰依序比這些項目，每個項目是一局，各隊為每一局排定上場人員（同一局各場由同一批人上場）。一局可以比 1 場，或 2 場加 1:1 時的加賽（三戰兩勝）。雪分只適用 01 遊戲，而且限多人賽（上場 2 人以上）。</p>
              </div>
            </div>
            {!pending ? (
              items.length === 0 ? (
                <Empty icon="target">沒有比賽項目。</Empty>
              ) : (
                <ul className="list compact">
                  {items.map((item, i) => (
                    <li key={item.id} className="row between">
                      <span>{i + 1}. {item.name} {item.team_game && <span className="badge yes">團體賽</span>} {item.games.length === 0 && <span className="badge pending">未對應比賽項目，不讓分</span>}</span>
                      <span className="faint">{item.slots} 人{item.games.length > 0 && `・${itemGamesText(item, gameOf)}`}</span>
                    </li>
                  ))}
                </ul>
              )
            ) : (
              <ItemsForm
                action={saveItemsAction.bind(null, id)}
                games={games.map((g) => ({ id: g.id, label: `${g.name}（${HANDICAP_TYPE_LABEL[g.handicap_type]}）`, active: g.active, zeroOne: isZeroOne(g) }))}
                items={items.map((it) => ({ id: it.id, name: it.name, slots: it.slots, games: it.games, legacyGameTypeId: it.game_type_id }))}
              />
            )}
          </section>

          {handicap && (
            <section className="card">
              <div className="card-head">
                <div>
                  <h2>讓分設定</h2>
                  <p>
                    兩隊交換排賽時，依選手等級（鳳凰等級表的低標／均標／高標）算出每一局的起始分數，顯示在當天賽事雙方選手旁。
                    個人賽每位選手各打一個分數：同一局中標準值最高的選手不讓分，其他人依與最高者的差距受讓。
                    團體賽同隊合打一個分數：依兩隊合計的差距，由合計低的一隊受讓。修改後比賽中的場次會重新計算。
                  </p>
                </div>
              </div>
              <form action={saveHandicapAction.bind(null, id)}>
                <div className="card-body">
                  <label className="option">
                    <input type="checkbox" name="hc_enabled" defaultChecked={handicap.enabled} />
                    <span><b>啟用讓分</b><small>關閉時不計算、不顯示起始分數</small></span>
                  </label>
                  <fieldset>
                    <legend>PPD 類（501、701、1101、Count Up）</legend>
                    <div className="fields">
                      <label className="field"><span>PPD 每差</span><input type="number" name="hc_ppd_step" required min={0.001} step={0.001} defaultValue={handicap.ppdStep} /></label>
                      <label className="field"><span>讓幾分</span><input type="number" name="hc_ppd_points" required min={0} step={0.01} defaultValue={handicap.ppdPoints} />
                        <small>可有小數，合計後不足 1 分捨去。扣分賽從起始分數扣（最低到項目的最低起始分數），加分賽加到起始分數（最多到項目的讓分上限）</small></label>
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend>MPR 類（Cricket、Cricket Count Up、Half It）</legend>
                    <p className="faint" style={{ margin: "0 0 8px" }}>Cricket Count Up 是加分賽：不讓 Mark，每個 Mark 直接換成「每 Mark 加幾分」的分數加到起始分數，最多到項目的讓分上限（251）。</p>
                    <div className="fields">
                      <label className="field"><span>MPR 每差</span><input type="number" name="hc_mpr_step" required min={0.001} step={0.001} defaultValue={handicap.mprStep} /></label>
                      <label className="field"><span>讓幾個 Mark</span><input type="number" name="hc_mpr_marks" required min={0} step={1} defaultValue={handicap.mprMarks} /></label>
                      <label className="field"><span>最多讓幾個 Mark</span><input type="number" name="hc_mark_max" required min={0} step={1} defaultValue={handicap.markMax} />
                        <small>超過的部分改為加分</small></label>
                      <label className="field"><span>超過後每 Mark 加幾分</span><input type="number" name="hc_mark_points" required min={0} step={1} defaultValue={handicap.markPoints} /></label>
                    </div>
                  </fieldset>
                  {items.some((item) => item.slots > 1) && (
                    <fieldset>
                      <legend>團體賽</legend>
                      <p className="faint" style={{ margin: "0 0 8px" }}>
                        勾選的局為團體賽：同隊選手合打一個分數，讓分依「本隊合計 − 對手合計」計算，同隊共用同一個起始分數。
                        沒勾選的多人局為個人賽，每位選手各打一個分數。01、加分賽、Cricket 都適用；開賽後也可以修改。
                      </p>
                      <div className="stack" style={{ gap: 8 }}>
                        {items.map((item, i) =>
                          item.slots > 1 ? (
                            <label key={item.id} className="option">
                              <input type="checkbox" name="team_item" value={item.id} defaultChecked={item.team_game} />
                              <span><b>{i + 1}. {item.name}</b><small>{item.slots} 人</small></span>
                            </label>
                          ) : null,
                        )}
                      </div>
                    </fieldset>
                  )}
                </div>
                <div className="card-foot"><button className="primary" type="submit">儲存讓分設定</button></div>
              </form>
            </section>
          )}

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
                  <li key={t.race_id}><Link href={`/system/teams/${t.team_id}`}>{t.team_name}</Link><div className="faint">主店：{t.venue_address || "未填主店地址"}</div></li>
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
