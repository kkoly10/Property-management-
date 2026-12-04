import Link from "next/link";
import { notFound } from "next/navigation";
import { FileCheck2 } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { EmptyState } from "@/components/crecy/empty-state";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { Button } from "@/components/ui/button";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { leaseEpisodeHistorySchema } from "@/lib/homeowner/lease-state";
import { getOrganizationContext } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function LeaseSetupHistoryPage({ params, searchParams }: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<{ after?: string }>;
}) {
  const [route, query] = await Promise.all([params, searchParams]);
  const unitId = queueRecordId(route.unitId);
  if (!unitId) notFound();
  const path = `/app/rentals/${unitId}/setup/history`;
  const backLink = <Button variant="ghost" asChild><Link href={`/app/rentals/${unitId}/setup`}>Back to rental setup</Link></Button>;
  if (!getPublicSupabaseConfig()) {
    if (unitId !== "80000000-0000-4000-8000-000000000008") notFound();
    return <div className="mx-auto max-w-4xl space-y-6">
      {backLink}
      <PageHeader title="Rental history" />
      <EmptyState icon={FileCheck2} title="No recorded rentals" description="Saved and completed rental setups appear here in a connected workspace." />
    </div>;
  }
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.customerPath !== "self_managing") notFound();
  const afterId = queueCursorId(query.after, "history");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_homeowner_lease_episode_history", {
    p_organization_id: context.active.organizationId, p_unit_id: unitId, p_after_setup_id: afterId, p_limit: 25,
  });
  if (error?.code === "42501" || error?.code === "P0002") notFound();
  const parsed = leaseEpisodeHistorySchema.safeParse(data);
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {backLink}
      <PageHeader title="Rental history" description={parsed.success ? `${parsed.data.total} recorded rentals` : undefined} />
      {error || !parsed.success ? (
        <p role="alert">Rental history is unavailable. <Link className="underline" href={path}>Return to the first page</Link>.</p>
      ) : (
        <>
          {parsed.data.items.length ? (
            <ul className="divide-y rounded-xl border bg-card" aria-label="Recorded rentals">
              {parsed.data.items.map((item) => (
                <li key={item.setupId}>
                  <Link href={{ pathname: `/app/rentals/${unitId}/setup`, query: { setupId: item.setupId } }}
                    className="block space-y-1 px-5 py-4 hover:bg-[var(--brand-subtle)]">
                    <p className="font-semibold">{item.householdName}</p>
                    <p className="text-sm text-muted-foreground">{item.startDate} · {item.possessionStatus.replaceAll("_", " ")}</p>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={FileCheck2} title="No recorded rentals on this page" />
          )}
          <QueuePagination path={path} view="history" afterId={afterId} nextId={parsed.data.nextId} />
        </>
      )}
    </div>
  );
}
