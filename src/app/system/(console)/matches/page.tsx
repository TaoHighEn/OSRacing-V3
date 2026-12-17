import Link from "next/link";
import { Empty, FlashMessage, PageHead, type Flash } from "@/app/admin/shared";
import { MatchTable } from "@/components/match";
import { listAllMatches, type MatchFilter } from "@/lib/matches";
import { requireSystemAdmin } from "@/lib/system";

export const dynamic = "force-dynamic";

const FILTERS: Record<MatchFilter, string> = { today: "今天", open: "未完成", review: "等待雙方確認", history: "歷史賽事" };

/** 所有聯賽的賽事：排賽、勝敗與 Award 的紀錄都從這裡查。 */
export default async function SystemMatchesPage({ searchParams }: { searchParams: Promise<Flash & { show?: string }> }) {
  await requireSystemAdmin();
  const flash = await searchParams;
  const show: MatchFilter = flash.show && flash.show in FILTERS ? (flash.show as MatchFilter) : "today";
  const matches = await listAllMatches(show);

  return (
    <>
      <PageHead title="賽事" subtitle="所有聯賽的賽程、兩隊排賽、每局勝敗與 Award 紀錄。" />
      <FlashMessage flash={flash} />
      <nav className="row" style={{ marginBottom: 16 }} aria-label="賽事篩選">
        {Object.entries(FILTERS).map(([key, label]) => (
          <Link key={key} href={`/system/matches?show=${key}`} className={`button sm${key === show ? " primary" : ""}`} aria-current={key === show ? "page" : undefined}>
            {label}
          </Link>
        ))}
      </nav>
      <section className="card">
        <div className="card-head"><h2>{FILTERS[show]}（{matches.length}）</h2></div>
        {matches.length === 0 ? (
          <Empty icon="target">沒有符合的賽事</Empty>
        ) : (
          <MatchTable matches={matches} showLeague action={(m) => <Link className="button sm" href={`/system/matches/${m.id}`}>明細</Link>} />
        )}
      </section>
    </>
  );
}
