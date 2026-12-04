import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { inspectionConditionLabel, inspectionCursor, inspectionDetail, inspectionPurposeLabel, inspectionWorkspace } from "@/lib/tenancies/condition-inspection";
import { InspectionForm } from "./inspection-form";

export default async function ConditionInspectionsPage({ params, searchParams }: {
  params: Promise<{ tenancyId: string }>;
  searchParams: Promise<{ beforeAt?: string; beforeId?: string; inspection?: string; new?: string }>;
}) {
  const tenancyId = z.uuid().safeParse((await params).tenancyId);
  if (!tenancyId.success) notFound();
  const query = await searchParams;
  const context = await getOrganizationContext();
  const path = `/app/tenancies/${tenancyId.data}/inspections`;
  const header = <header className="space-y-2">
    <Button asChild variant="ghost"><Link href={`/app/tenancies/${tenancyId.data}/closeout`}>Back to tenancy</Link></Button>
    <h1 className="text-3xl font-semibold tracking-tight">Condition inspections</h1>
  </header>;
  if (context.state !== "active") return <div className="space-y-4">{header}<p>Open the workspace for this tenancy.</p></div>;
  const organizationId = context.active.organizationId;
  const cursor = inspectionCursor.safeParse({ createdAt: query.beforeAt, id: query.beforeId });
  const selectedId = query.inspection ? z.uuid().safeParse(query.inspection) : null;
  if (selectedId && !selectedId.success) notFound();

  const scope = { p_organization_id: organizationId, p_tenancy_id: tenancyId.data };
  const client = await createClient();
  const [{ data, error }, selected] = await Promise.all([
    client.rpc("list_tenancy_condition_inspections", {
      ...scope, p_before_at: cursor.success ? cursor.data.createdAt : null, p_before_id: cursor.success ? cursor.data.id : null,
    }),
    selectedId?.success ? client.rpc("get_tenancy_condition_inspection", { ...scope, p_inspection_id: selectedId.data }) : null,
  ]);
  if (error?.code === "P0002" || error?.code === "42501" || selected?.error?.code === "P0002" || selected?.error?.code === "42501") notFound();
  const workspace = inspectionWorkspace.safeParse(data);
  if (error || !workspace.success) return <div className="space-y-4">{header}<p role="alert">The inspection register could not be loaded.</p></div>;
  const detail = inspectionDetail.safeParse(selected?.data);
  const record = detail.success && detail.data.id === selectedId?.data ? detail.data : null;
  const { canManage, items, nextCursor } = workspace.data;
  const creating = canManage && query.new === "1" && !selectedId;
  const nextHref = nextCursor ? `${path}?${new URLSearchParams({ beforeAt: nextCursor.createdAt, beforeId: nextCursor.id })}` : null;

  return <div className="mx-auto max-w-3xl space-y-5">
    {header}
    {canManage ? <Button asChild variant="outline"><Link href={`${path}?new=1`}>New inspection</Link></Button> : null}
    {creating || record ? <section className="space-y-4 rounded-xl border p-4 sm:p-5">
      <h2 className="text-lg font-semibold">{record ? `${inspectionPurposeLabel[record.purpose]} inspection` : "New inspection"}</h2>
      {record && (record.finalizedAt || !canManage) ? <>
        <p className="text-sm">Observed <time dateTime={record.observedOn}>{record.observedOn}</time> · {record.finalizedAt ? "Finalized" : "Draft"}</p>
        <dl className="divide-y">
          {record.checklist.map((item, index) => <div className="py-2" key={index}>
            <dt className="break-words font-medium">{item.label}</dt>
            <dd className="text-sm">{inspectionConditionLabel[item.condition]}</dd>
            {item.notes ? <dd className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{item.notes}</dd> : null}
          </div>)}
        </dl>
        {record.notes ? <p className="whitespace-pre-wrap break-words text-sm">{record.notes}</p> : null}
      </> : <>
        <p className="text-sm text-muted-foreground">Record the observed condition here. File signed reports and photos through your document workflow.</p>
        <InspectionForm key={record ? `${record.id}-${record.version}` : "new"} organizationId={organizationId} tenancyId={tenancyId.data}
          id={record?.id ?? crypto.randomUUID()} operationId={crypto.randomUUID()} inspection={record} />
      </>}
    </section> : selectedId ? <p role="alert">This inspection could not be loaded.</p> : null}
    <section className="space-y-3 rounded-xl border p-4 sm:p-5">
      <h2 className="text-lg font-semibold">Inspection history</h2>
      {items.length ? <ul className="divide-y">
        {items.map(item => <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={item.id}>
          <Link href={`${path}?inspection=${item.id}`} className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline">
            {inspectionPurposeLabel[item.purpose]} · {item.observedOn}
          </Link>
          <Badge variant={item.finalizedAt ? "success" : "neutral"}>{item.finalizedAt ? "Finalized" : "Draft"}</Badge>
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">No inspections on this page.</p>}
      <div className="flex flex-wrap gap-2">
        {cursor.success ? <Button asChild variant="outline"><Link href={path}>Newest inspections</Link></Button> : null}
        {nextHref ? <Button asChild variant="outline"><Link href={nextHref}>Older inspections</Link></Button> : null}
      </div>
    </section>
  </div>;
}
