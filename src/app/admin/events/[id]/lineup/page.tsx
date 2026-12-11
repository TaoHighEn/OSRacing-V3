import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icons";
import { requireAdmin } from "@/lib/auth";
import { formatDate, formatInstant } from "@/lib/dates";
import { getLineup, getLineupEvent, listCandidates, listItems } from "@/lib/leagues";
import { saveLineupAction, sendLineupAction } from "../../../actions";
import { Empty, FlashMessage, PageHead, type Flash } from "../../../shared";
import { ConfirmButton } from "../../../ui";

export const dynamic = "force-dynamic";

export default async function LineupPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Flash>;
}) {
  const team = await requireAdmin();
  const { id } = await params;
  const event = await getLineupEvent(team.id, id);
  if (!event) notFound();
  const flash = await searchParams;

  const [items, candidates, lineup] = await Promise.all([
    listItems(event.league_id),
    listCandidates(event.id, event.race_id),
    getLineup(event.id),
  ]);
  const assigned = new Map(lineup.map((l) => [`${l.item_id}:${l.slot}`, l.player_id]));
  // 已排但後來改回「不參加」的人仍顯示，方便看出要換人。
  const extra = lineup.filter((l) => !candidates.some((c) => c.id === l.player_id));
  const people = new Set(lineup.map((l) => l.player_id));
  const reachable = candidates.filter((c) => people.has(c.id) && c.has_line).length;

  return (
    <>
      <PageHead
        crumb={<Link href={`/admin/races/${event.race_id}`}>{event.race_name}</Link>}
        title={`${formatDate(event.event_date)} 出賽安排`}
        subtitle={`${event.start_time} 開賽${event.closed_at ? "・登記已截止" : "・登記中"}・可排回覆「參加」的 ${candidates.length} 位成員`}
      />
      <FlashMessage flash={flash} />

      {items.length === 0 ? (
        <section className="card">
          <Empty icon="🎯">
            這個聯賽還沒有比賽項目。<br />
            <Link href={`/admin/leagues/${event.league_id}`}>到聯賽資訊新增項目</Link>
          </Empty>
        </section>
      ) : (
        <div className="grid grid-main">
          <div>
            <section className="card">
              <div className="card-head">
                <div>
                  <h2>排定上場人員</h2>
                  <p>同一個項目不可重複排同一人；不同項目可以排同一人。只有本隊看得到。</p>
                </div>
              </div>
              <form action={saveLineupAction.bind(null, event.id)}>
                <ul className="list compact">
                  {items.map((item) => (
                    <li key={item.id}>
                      <div className="row between" style={{ marginBottom: 8 }}>
                        <b>{item.name}</b>
                        <span className="faint">{item.slots} 人</span>
                      </div>
                      <div style={{ display: "grid", gap: 8, gridTemplateColumns: `repeat(${Math.min(item.slots, 4)}, minmax(0, 1fr))` }}>
                        {Array.from({ length: item.slots }, (_, i) => i + 1).map((slot) => {
                          const current = assigned.get(`${item.id}:${slot}`) ?? "";
                          return (
                            <select key={slot} name={`slot_${item.id}_${slot}`} defaultValue={current} aria-label={`${item.name} 第 ${slot} 位`}>
                              <option value="">— 未排 —</option>
                              {candidates.map((c) => (
                                <option key={c.id} value={c.id}>{c.label}{c.has_line ? "" : "（無 LINE）"}</option>
                              ))}
                              {extra.filter((l) => l.player_id === current).slice(0, 1).map((l) => (
                                <option key={l.player_id} value={l.player_id}>{l.label}（已不參加）</option>
                              ))}
                            </select>
                          );
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
                <div className="card-foot">
                  <button className="primary" type="submit" disabled={candidates.length === 0}>儲存安排</button>
                  {candidates.length === 0 && <span className="faint">還沒有成員回覆參加</span>}
                </div>
              </form>
            </section>
          </div>

          <div>
            <section className="card">
              <div className="card-head">
                <div>
                  <h2>傳送給上場隊友</h2>
                  <p>透過本隊 LINE Bot 傳給有排到的隊友，每人一則（計入本隊的訊息額度）。排錯了可以修改後再傳一次。</p>
                </div>
              </div>
              <div className="card-body">
                {event.lineup_sent_at
                  ? <div className="faint">上次傳送：{formatInstant(event.lineup_sent_at)}，{event.lineup_recipients} 位</div>
                  : <div className="faint">尚未傳送</div>}
                {extra.length > 0 && (
                  <div className="alert error" style={{ margin: "10px 0 0" }}>
                    {extra.map((l) => l.label).join("、")} 已改為不參加，請先換人並儲存。
                  </div>
                )}
              </div>
              <div className="card-foot">
                <form action={sendLineupAction.bind(null, event.id)}>
                  <ConfirmButton
                    className="primary"
                    message={`確定要透過本隊 LINE 傳送出賽安排給 ${reachable} 位隊友嗎？（每位計一則訊息額度。請先儲存安排）`}
                  >
                    <Icon name="send" size={16} /> 傳送出賽安排（{reachable} 位）
                  </ConfirmButton>
                </form>
              </div>
            </section>

            <section className="card">
              <div className="card-head"><h2>回覆參加（{candidates.length}）</h2></div>
              <div className="card-body">
                {candidates.length === 0 ? (
                  <span className="faint">—</span>
                ) : (
                  <div className="namelist yes">
                    {candidates.map((c) => (
                      <span className="n" key={c.id}>{c.label}{people.has(c.id) ? " ✓" : ""}</span>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
