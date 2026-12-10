import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { moveInHistoryCursor, moveInHistoryPage } from "@/lib/tenancies/move-in-state";
import { HandoverActivityList, handoverHistoryHref } from "../handover-activity-list";

export default async function TenancyMoveInHistoryPage({ params, searchParams }: {
  params: Promise<{ tenancyId: string }>;
  searchParams: Promise<{ before?: string | string[] }>;
}) {
  const [route, query] = await Promise.all([params, searchParams]);
  const tenancy = z.uuid().safeParse(route.tenancyId);
  if (!tenancy.success) notFound();
  const tenancyId = tenancy.data;
  const context = await getOrganizationContext();
  const back = `/app/tenancies/${tenancyId}/move-in#handover-activity`;
  const header = <>
    <Button asChild variant="outline"><Link href={back}>Return to recent handover activity</Link></Button>
    <h1 className="text-3xl font-semibold tracking-tight">Handover activity</h1>
  </>;
  if (context.state !== "active") return <div className="max-w-3xl space-y-4">
    {header}<p>Open the tenancy workspace to view its handover activity.</p>
  </div>;

  const before = moveInHistoryCursor(query.before, tenancyId);
  const invalidCursor = <div className="max-w-3xl space-y-4">{header}
    <p role="status">This handover activity link is unavailable.</p>
  </div>;
  if (query.before !== undefined && before === null) return invalidCursor;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_tenancy_move_in_history_page", {
    p_organization_id: context.active.organizationId, p_tenancy_id: tenancyId, p_before_version: before, p_limit: 25,
  });
  if (error?.code === "P0002" || error?.code === "42501") notFound();
  if (error?.message === "INVALID_MOVE_IN_HISTORY_CURSOR") return invalidCursor;
  const history = moveInHistoryPage.safeParse(data);
  if (error || !history.success || history.data.tenancyId !== tenancyId) return <div className="max-w-3xl space-y-4">
    {header}<p role="alert">The handover activity could not be loaded. Refresh and try again.</p>
  </div>;

  return <div className="max-w-3xl space-y-4">
    {header}
    {history.data.events.length ? <section className="rounded-xl border p-4" aria-label="Recorded handover events">
      <HandoverActivityList events={history.data.events} />
    </section> : <p>No earlier handover events were recorded.</p>}
    {history.data.nextBeforeVersion !== null && <Button asChild variant="outline" size="sm">
      <Link rel="next" href={handoverHistoryHref(tenancyId, history.data.nextBeforeVersion)}>Older handover activity</Link>
    </Button>}
  </div>;
}
