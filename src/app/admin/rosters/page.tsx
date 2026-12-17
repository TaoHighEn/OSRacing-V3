import { requireAdmin } from "@/lib/auth";
import { ensureDailyClock } from "@/lib/clock";
import { sweepOverdue } from "@/lib/close";
import { listClosedEvents } from "@/lib/events";
import { EventCard } from "../event-card";
import { Empty, FlashMessage, PageHead, type Flash } from "../shared";

export const dynamic = "force-dynamic";

export default async function RostersPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  await ensureDailyClock();
  await sweepOverdue();
  const closed = await listClosedEvents(team.id, 40);

  return (
    <>
      <PageHead title="場次紀錄" subtitle="截止後封存的名單，內容不會再變動。登記中的場次請看總覽。" />
      <FlashMessage flash={flash} />
      {closed.length === 0 ? (
        <section className="card"><Empty icon="list">還沒有已封存的場次</Empty></section>
      ) : (
        <div className="grid grid-2">
          {closed.map((event) => <EventCard key={event.id} event={event} showRace />)}
        </div>
      )}
    </>
  );
}
