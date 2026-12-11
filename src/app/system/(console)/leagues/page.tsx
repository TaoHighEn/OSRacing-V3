import Link from "next/link";
import { ConfirmButton } from "@/app/admin/ui";
import { Empty, FlashMessage, LeagueFields, PageHead, type Flash } from "@/app/admin/shared";
import { Icon } from "@/components/icons";
import { formatWeekdays } from "@/lib/dates";
import { listItems, listLeagueTeams, listLeagues } from "@/lib/leagues";
import { requireSystemAdmin } from "@/lib/system";
import { createLeagueSystemAction, deleteLeagueSystemAction } from "../../actions";

export const dynamic = "force-dynamic";

export default async function SystemLeaguesPage({ searchParams }: { searchParams: Promise<Flash> }) {
  await requireSystemAdmin();
  const flash = await searchParams;
  const leagues = await listLeagues(null);
  const details = await Promise.all(leagues.map(async (l) => ({ teams: await listLeagueTeams(l.id), items: await listItems(l.id) })));

  return (
    <>
      <PageHead title="聯賽" subtitle="所有隊伍共用的聯賽。系統管理員可以建立、修改與刪除任何聯賽；隊伍管理員只能刪除自己建立的聯賽。" />
      <FlashMessage flash={flash} />
      <section className="card">
        {leagues.length === 0 ? (
          <Empty icon="🎯">還沒有任何聯賽</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table stack-sm">
              <thead>
                <tr><th>聯賽</th><th>時間</th><th>比賽項目</th><th>參加隊伍</th><th>建立者</th><th /></tr>
              </thead>
              <tbody>
                {leagues.map((league, i) => (
                  <tr key={league.id}>
                    <td data-label="聯賽">
                      <Link href={`/system/leagues/${league.id}`}><b>{league.name}</b></Link>
                      {league.note && <div className="faint">{league.note}</div>}
                    </td>
                    <td data-label="時間">
                      <div>{formatWeekdays(league.weekdays)}</div>
                      <div className="faint">{league.start_time} 開賽</div>
                    </td>
                    <td data-label="比賽項目">{details[i].items.map((it) => `${it.name}（${it.slots}）`).join("、") || <span className="faint">—</span>}</td>
                    <td data-label="參加隊伍">{details[i].teams.map((t) => t.team_name).join("、") || <span className="faint">—</span>}</td>
                    <td data-label="建立者">{league.creator_name ?? "—"}</td>
                    <td data-label="" style={{ textAlign: "right" }}>
                      <div className="row nowrap" style={{ justifyContent: "flex-end" }}>
                      <Link className="button sm" href={`/system/leagues/${league.id}`}>管理</Link>
                      <form action={deleteLeagueSystemAction.bind(null, league.id)}>
                        <ConfirmButton className="sm danger" message={`確定要刪除「${league.name}」嗎？${details[i].teams.length} 個參加的隊伍都會受影響。`}>刪除</ConfirmButton>
                      </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2><Icon name="plus" size={16} /> 建立聯賽</h2>
            <p>只填聯賽資訊；建立後再新增比賽項目。系統建立的聯賽不會自動讓任何隊伍參加，各隊在自己的「聯賽」頁按「參加」。</p>
          </div>
        </div>
        <div className="card-body">
          <form action={createLeagueSystemAction}>
            <LeagueFields />
            <button className="primary" type="submit">建立聯賽</button>
          </form>
        </div>
      </section>
    </>
  );
}
