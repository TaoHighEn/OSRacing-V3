import { ConfirmButton } from "@/app/admin/ui";
import { Empty, FlashMessage, PageHead, type Flash } from "@/app/admin/shared";
import { Icon } from "@/components/icons";
import { HANDICAP_TYPE_LABEL, listGameTypes, SCORING_LABEL, type GameType } from "@/lib/game-types";
import { listRatingLevels } from "@/lib/handicap/store";
import { requireSystemAdmin } from "@/lib/system";
import {
  createGameTypeAction,
  deleteGameTypeAction,
  moveGameTypeAction,
  toggleGameTypeAction,
  updateGameTypeAction,
} from "../../actions";

export const dynamic = "force-dynamic";

/** 項目的欄位：名稱、讓分類型、計分方式、起始分數、最低起始分數、讓分上限。新增與修改共用。 */
function GameFields({ game }: { game?: GameType }) {
  return (
    <>
      <label className="game-name"><span>名稱</span>
        <input type="text" name="name" required maxLength={30} defaultValue={game?.name} placeholder="例如：501" />
      </label>
      <label><span>讓分類型</span>
        <select name="handicap_type" defaultValue={game?.handicap_type ?? "ppd"}>
          {Object.entries(HANDICAP_TYPE_LABEL).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </label>
      <label><span>計分方式</span>
        <select name="scoring" defaultValue={game?.scoring ?? "countdown"}>
          {Object.entries(SCORING_LABEL).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </label>
      <label><span>起始分數</span>
        <input type="number" name="base_score" min={0} max={100000} step={1} defaultValue={game?.base_score ?? 0} />
      </label>
      <label title="扣分賽讓分後最低扣到幾分"><span>最低起始</span>
        <input type="number" name="min_score" min={0} max={100000} step={1} defaultValue={game?.min_score ?? ""} placeholder="不限" />
      </label>
      <label title="加分賽最多讓幾分"><span>讓分上限</span>
        <input type="number" name="max_points" min={0} max={100000} step={1} defaultValue={game?.max_points ?? ""} placeholder="不限" />
      </label>
    </>
  );
}

const fmt = (n: number | null) => (n == null ? "以上" : n.toFixed(2));

export default async function SystemGamesPage({ searchParams }: { searchParams: Promise<Flash> }) {
  await requireSystemAdmin();
  const flash = await searchParams;
  const [games, levels] = await Promise.all([listGameTypes(), listRatingLevels()]);

  return (
    <>
      <PageHead
        title="比賽項目"
        subtitle="聯賽的比賽項目從這份清單選。讓分類型決定依 PPD 或 MPR 計算；起始分數是 01 的起始分（501、701…），加分賽與 Cricket 類填 0；最低起始分數是扣分賽讓分後最低扣到幾分、讓分上限是加分賽最多讓幾分（例如 Count Up、Cricket Count Up 251），空白不限。Cricket Count Up 請選 MPR＋加分賽：依 MPR 差距，每個 Mark 換成分數直接讓分。團體賽在各聯賽的「讓分設定」勾選。"
      />
      <FlashMessage flash={flash} />
      <section className="card">
        <div className="card-head">
          <div>
            <h2>比賽項目清單（{games.length}）</h2>
            <p>最低起始：扣分賽讓分後最低扣到幾分；讓分上限：加分賽最多讓幾分；空白不限。改名會同步更新使用中的聯賽；使用中的項目不能刪除，可以停用。</p>
          </div>
        </div>
        {games.length === 0 ? (
          <Empty icon="target">還沒有比賽項目</Empty>
        ) : (
          <ul className="list compact">
            {games.map((g, i) => (
              <li key={g.id} className="game-item">
                <form action={updateGameTypeAction.bind(null, g.id)} className="game-grid">
                  <span className="faint game-no">{i + 1}.</span>
                  <GameFields game={g} />
                  <button type="submit" className="sm">儲存</button>
                </form>
                <div className="row game-actions">
                  {!g.active && <span className="badge no">停用</span>}
                  {g.used > 0 && <span className="faint">{g.used} 個聯賽項目</span>}
                  <form action={moveGameTypeAction.bind(null, g.id, -1)}>
                    <button type="submit" className="sm ghost" disabled={i === 0} aria-label="上移">↑</button>
                  </form>
                  <form action={moveGameTypeAction.bind(null, g.id, 1)}>
                    <button type="submit" className="sm ghost" disabled={i === games.length - 1} aria-label="下移">↓</button>
                  </form>
                  <form action={toggleGameTypeAction.bind(null, g.id, !g.active)}>
                    <button type="submit" className="sm ghost">{g.active ? "停用" : "啟用"}</button>
                  </form>
                  {g.used === 0 && (
                    <form action={deleteGameTypeAction.bind(null, g.id)}>
                      <ConfirmButton className="sm ghost" message={`確定要刪除「${g.name}」嗎？`}>刪除</ConfirmButton>
                    </form>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="card-foot">
          <form action={createGameTypeAction} className="game-grid">
            <span className="faint game-no">＋</span>
            <GameFields />
            <button className="primary" type="submit"><Icon name="plus" size={15} /> 新增項目</button>
          </form>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>鳳凰等級表</h2>
            <p>讓分以選手等級換算標準 PPD／MPR：xx.0～xx.3 取區間下限（低標）、xx.4～xx.6 取中間（均標）、xx.7～xx.9 取上限（高標）。資料來源：{levels[0] ? "ADA Rating Chart（鳳凰香港官網）" : "—"}。</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>等級</th><th>PPD（01）</th><th>MPR（Cricket）</th></tr></thead>
            <tbody>
              {levels.map((l) => (
                <tr key={l.level}>
                  <td>Lv.{l.level}</td>
                  <td>{l.ppd_min.toFixed(2)} – {fmt(l.ppd_max)}</td>
                  <td>{l.mpr_min.toFixed(2)} – {fmt(l.mpr_max)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
