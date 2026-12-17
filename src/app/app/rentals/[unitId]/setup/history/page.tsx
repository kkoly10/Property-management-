import Link from "next/link";
import { notFound } from "next/navigation";
import { FileCheck2 } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { EmptyState } from "@/components/crecy/empty-state";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { leaseEpisodeHistorySchema } from "@/lib/homeowner/lease-state";
import { getOrganizationContext } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { rentalLeaseHistoryPath, rentalLeaseSetupPath } from "../../../existing-renter-path";
import { RENTAL_HISTORY_COPY } from "../lease-setup-copy";

export const dynamic = "force-dynamic";

export default async function LeaseSetupHistoryPage({ params, searchParams }: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<{ after?: string | string[]; lang?: string | string[] }>;
}) {
  const [route, query] = await Promise.all([params, searchParams]);
  const unitId = queueRecordId(route.unitId);
  if (!unitId) notFound();
  const locale = authEntryLocale(query.lang);
  const copy = RENTAL_HISTORY_COPY[locale];
  const firstPage = rentalLeaseHistoryPath(unitId, locale);
  const backLink = <Button variant="ghost" asChild><Link href={rentalLeaseSetupPath(unitId, locale)}>{copy.back}</Link></Button>;
  if (!getPublicSupabaseConfig()) {
    if (unitId !== "80000000-0000-4000-8000-000000000008") notFound();
    return <div lang={locale} className="mx-auto max-w-4xl space-y-6">
      {backLink}
      <PageHeader title={copy.title} />
      <EmptyState icon={FileCheck2} title={copy.previewEmpty} description={copy.previewHelp} />
    </div>;
  }
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.customerPath !== "self_managing") notFound();
  const afterId = queueCursorId(query.after, "history");
  const invalidCursor = query.after !== undefined && !afterId;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_homeowner_lease_episode_history", {
    p_organization_id: context.active.organizationId, p_unit_id: unitId, p_after_setup_id: afterId,
    // The scope check runs before rejecting this deliberately invalid page size.
    p_limit: invalidCursor ? 0 : 25,
  });
  if (error?.code === "42501" || error?.code === "P0002") notFound();
  const cursorUnavailable = error?.code === "22023" && (error.message === "INVALID_EPISODE_CURSOR"
    || (invalidCursor && error.message === "INVALID_EPISODE_PAGE"));
  const parsed = leaseEpisodeHistorySchema.safeParse(data);
  const history = !error && !invalidCursor && parsed.success ? parsed.data : null;
  return (
    <div lang={locale} className="mx-auto max-w-4xl space-y-6">
      {backLink}
      <PageHeader title={copy.title} description={history ? copy.total(history.total) : undefined} />
      {!history ? (
        <p role="alert">{cursorUnavailable ? copy.pageUnavailable : copy.unavailable}{" "}
          <Link className="underline" href={firstPage}>{copy.recover}</Link></p>
      ) : (
        <>
          {history.items.length ? (
            <ul className="divide-y rounded-xl border bg-card" aria-label={copy.list}>
              {history.items.map((item) => (
                <li key={item.setupId}>
                  <Link href={rentalLeaseSetupPath(unitId, locale, { setupId: item.setupId })}
                    className="block space-y-1 px-5 py-4 hover:bg-[var(--brand-subtle)] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring">
                    <p className="break-words font-semibold">{item.householdName}</p>
                    <p className="text-sm text-muted-foreground">
                      <time dateTime={item.startDate}>{item.startDate}</time> · {copy.possession[item.possessionStatus]}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={FileCheck2} title={copy.empty} />
          )}
          {(afterId || history.nextId) && <nav aria-label={copy.pageNavigation} className="flex flex-wrap gap-2 px-5 py-4">
            {afterId && <Button size="sm" variant="outline" asChild><Link href={firstPage}>{copy.first}</Link></Button>}
            {history.nextId && <Button size="sm" variant="outline" asChild>
              <Link rel="next" href={rentalLeaseHistoryPath(unitId, locale, history.nextId)}>{copy.next}</Link>
            </Button>}
          </nav>}
        </>
      )}
    </div>
  );
}
