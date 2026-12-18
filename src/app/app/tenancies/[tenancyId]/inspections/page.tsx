import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getInspectionEvidenceOptionsPage } from "@/lib/data/inspection-evidence-options";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { conditionChecklistTemplates, depositNoticeOptions, inspectionConditionLabel, inspectionCursor, inspectionDetail,
  inspectionDeliveryOptions, inspectionEvidence, inspectionPurposeLabel, inspectionRepairLinks, inspectionWorkspace } from "@/lib/tenancies/condition-inspection";
import { inspectionAppointments } from "@/lib/tenancies/inspection-appointments";
import { InspectionAppointmentPanel } from "./appointment-panel";
import { InspectionDepositNoticeForm } from "./deposit-notice-form";
import { InspectionDeliveryForm } from "./delivery-form";
import { InspectionEvidenceForm } from "./evidence-form";
import { InspectionRepairForm } from "./repair-form";
import { InspectionForm } from "./inspection-form";
import { ChecklistTemplateDraftForm, SaveChecklistTemplateForm } from "./template-forms";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Condition inspections" };

export default async function ConditionInspectionsPage({ params, searchParams }: {
  params: Promise<{ tenancyId: string }>;
  searchParams: Promise<{ beforeAt?: string; beforeId?: string; inspection?: string; new?: string; evidence?: string; evidenceVersion?: string | string[];
    appointmentBeforeAt?: string; appointmentBeforeId?: string }>;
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
  const appointmentCursor = inspectionCursor.safeParse({ createdAt: query.appointmentBeforeAt, id: query.appointmentBeforeId });
  const selectedId = query.inspection ? z.uuid().safeParse(query.inspection) : null;
  if (selectedId && !selectedId.success) notFound();

  const scope = { p_organization_id: organizationId, p_tenancy_id: tenancyId.data };
  const client = await createClient();
  const [{ data, error }, selected, appointmentResult] = await Promise.all([
    client.rpc("list_tenancy_condition_inspections", {
      ...scope, p_before_at: cursor.success ? cursor.data.createdAt : null, p_before_id: cursor.success ? cursor.data.id : null,
    }),
    selectedId?.success ? client.rpc("get_tenancy_condition_inspection", { ...scope, p_inspection_id: selectedId.data }) : null,
    context.active.customerPath === "property_manager" ? client.rpc("list_tenancy_inspection_appointments", {
      ...scope, p_before_at: appointmentCursor.success ? appointmentCursor.data.createdAt : null,
      p_before_id: appointmentCursor.success ? appointmentCursor.data.id : null,
    }) : null,
  ]);
  if (error?.code === "P0002" || error?.code === "42501" || selected?.error?.code === "P0002" || selected?.error?.code === "42501") notFound();
  const workspace = inspectionWorkspace.safeParse(data);
  if (error || !workspace.success) return <div className="space-y-4">{header}<p role="alert">The inspection register could not be loaded.</p></div>;
  const detail = inspectionDetail.safeParse(selected?.data);
  const record = detail.success && detail.data.id === selectedId?.data ? detail.data : null;
  const { canManage, items, nextCursor } = workspace.data;
  const creating = canManage && query.new === "1" && !selectedId;
  const editing = canManage && (creating || (record && !record.finalizedAt));
  const canManageTemplates = canManage && context.active.customerPath === "property_manager";
  const evidenceSearch = typeof query.evidence === "string" ? query.evidence.trim().slice(0, 80) : "";
  const requestedVersion = queueRecordId(query.evidenceVersion);
  const appointments = inspectionAppointments.safeParse(appointmentResult?.data);
  const finalizedInspection = record?.finalizedAt ? record : null;
  const noticeRecord = canManage && record?.finalizedAt && record.purpose === "move_out" ? record : null;
  const [deliveryOptions, linkedEvidence, evidenceOptions, repairOptions, previousRecord, noticeOptions, templateOptions, auth] = await Promise.all([
    canManage && record?.finalizedAt
      ? client.rpc("get_condition_inspection_delivery_options", { ...scope, p_inspection_id: record.id })
      : null,
    record ? client.rpc("get_condition_inspection_evidence", { ...scope, p_inspection_id: record.id }) : null,
    canManage && record && !record.finalizedAt ? getInspectionEvidenceOptionsPage(organizationId, tenancyId.data, record.id, {
      query: evidenceSearch, selectedId: requestedVersion ?? undefined,
    }) : null,
    record?.finalizedAt ? client.rpc("list_condition_inspection_repairs", { ...scope, p_inspection_id: record.id }) : null,
    finalizedInspection ? Promise.resolve(client.rpc("get_previous_finalized_condition_inspection", {
      ...scope, p_inspection_id: finalizedInspection.id,
    })).catch(() => null) : null,
    noticeRecord ? client.rpc("get_inspection_deposit_notice_options", { ...scope, p_inspection_id: noticeRecord.id }) : null,
    creating && canManageTemplates ? client.rpc("list_condition_checklist_templates", scope) : null,
    editing || record?.finalizedAt || (appointments.success && appointments.data.canManage) ? client.auth.getUser() : null,
  ]);
  const actorId = auth?.error ? null : auth?.data.user?.id;
  const recipients = inspectionDeliveryOptions.safeParse(deliveryOptions?.data);
  const evidence = inspectionEvidence.safeParse(linkedEvidence?.data);
  const alreadyLinked = evidence.success && evidence.data.attached.some((file) => file.versionId === requestedVersion);
  const evidencePage = evidenceOptions?.mode === "ready" ? evidenceOptions : null;
  const previous = previousRecord && !previousRecord.error ? inspectionDetail.nullable().safeParse(previousRecord.data) : null;
  const prior = previous?.success ? previous.data : null;
  const comparison = prior?.finalizedAt && prior.id !== finalizedInspection?.id ? prior : null;
  const notices = depositNoticeOptions.safeParse(noticeOptions?.data);
  const templates = conditionChecklistTemplates.safeParse(templateOptions?.data);
  const repairs = inspectionRepairLinks.safeParse(repairOptions?.data);
  const findings = record && repairs.success ? record.checklist.flatMap((item, index) =>
    item.condition === "needs_attention" && !repairs.data.some((repair) => repair.itemIndex === index)
      ? [{ index, label: item.label }] : []) : [];
  const nextHref = nextCursor ? `${path}?${new URLSearchParams({ beforeAt: nextCursor.createdAt, beforeId: nextCursor.id })}` : null;

  return <div className="mx-auto max-w-3xl space-y-5">
    {header}
    {canManage ? <Button asChild variant="outline"><Link href={`${path}?new=1`}>New inspection</Link></Button> : null}
    {templateOptions && templates.success && templates.data.length ? <section className="space-y-4 rounded-xl border p-4 sm:p-5">
      <h2 className="text-lg font-semibold">Start from a saved checklist</h2>
      <ChecklistTemplateDraftForm organizationId={organizationId} tenancyId={tenancyId.data} inspectionId={crypto.randomUUID()}
        operationId={crypto.randomUUID()} templates={templates.data} />
    </section> : templateOptions && !templates.success ? <p role="alert">Saved checklist templates could not be loaded.</p> : null}
    {creating || record ? <section className="space-y-4 rounded-xl border p-4 sm:p-5">
      <h2 className="text-lg font-semibold">{record ? `${inspectionPurposeLabel[record.purpose]} inspection` : "Start a blank inspection"}</h2>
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
        {deliveryOptions ? recipients.success
          ? <InspectionDeliveryForm organizationId={organizationId} tenancyId={tenancyId.data} inspectionId={record.id} recipients={recipients.data} />
          : <p role="alert">The resident review could not be loaded.</p> : null}
      </> : <>
        <p className="text-sm text-muted-foreground">Record the observed condition here. File signed reports and photos through your document workflow.</p>
        {actorId ? <InspectionForm key={`${organizationId}/${actorId}/${tenancyId.data}/${record?.id ?? "new"}/${record?.version ?? 0}`}
          organizationId={organizationId} actorId={actorId} tenancyId={tenancyId.data}
          id={record?.id ?? crypto.randomUUID()} operationId={crypto.randomUUID()} inspection={record} />
          : <p role="alert">The signed-in account could not be verified. Reopen this inspection to continue.</p>}
      </>}
    </section> : selectedId ? <p role="alert">This inspection could not be loaded.</p> : null}
    {record && canManageTemplates ? <details className="rounded-xl border p-4 sm:p-5">
      <summary className="min-h-11 cursor-pointer font-medium">Reuse this checklist</summary>
      <p className="mb-3 text-sm text-muted-foreground">Save the current checklist labels for this property. Use generic labels that can be shared with colleagues who manage its leases.</p>
      <SaveChecklistTemplateForm key={`${record.id}-${record.version}`} organizationId={organizationId} tenancyId={tenancyId.data}
        inspectionId={record.id} sourceVersion={record.version} operationId={crypto.randomUUID()} />
    </details> : null}
    {comparison ? <details className="rounded-xl border p-4 sm:p-5">
      <summary className="min-h-11 cursor-pointer font-medium">Compare with the previous finalized inspection</summary>
      <div className="space-y-2 pt-2 text-sm">
        <Link className="font-medium underline underline-offset-4" href={`${path}?inspection=${comparison.id}`}>
          {inspectionPurposeLabel[comparison.purpose]} · {comparison.observedOn}
        </Link>
        <dl className="divide-y">
          {comparison.checklist.map((item, index) => <div className="py-2" key={index}>
            <dt className="break-words font-medium">{item.label}</dt>
            <dd>{inspectionConditionLabel[item.condition]}</dd>
            {item.notes ? <dd className="whitespace-pre-wrap break-words text-muted-foreground">{item.notes}</dd> : null}
          </div>)}
        </dl>
        {comparison.notes ? <p className="whitespace-pre-wrap break-words">{comparison.notes}</p> : null}
      </div>
    </details> : finalizedInspection && (!previous?.success || previous.data !== null) ? (
      <section className="space-y-3 rounded-xl border p-4 sm:p-5" aria-labelledby="inspection-comparison-unavailable">
        <div role="alert">
          <h2 className="font-semibold" id="inspection-comparison-unavailable">Previous finalized inspection unavailable</h2>
        </div>
        <form method="get" action={path}>
          <input name="inspection" type="hidden" value={finalizedInspection.id} />
          <Button size="sm" variant="outline" type="submit">Retry comparison</Button>
        </form>
      </section>
    ) : null}
    {record && evidence.success ? <section className="space-y-4 rounded-xl border p-4 sm:p-5">
      <h2 className="text-lg font-semibold">Linked evidence</h2>
      {evidence.data.attached.length ? <ul className="divide-y">
        {evidence.data.attached.map((file) => <li id={`linked-inspection-evidence-${file.versionId}`} className="scroll-mt-24 py-2 text-sm" key={file.versionId}>
          {file.available ? <a className="underline underline-offset-4"
            href={`/api/v1/documents/${file.documentId}/download?versionId=${file.versionId}`}>{file.title} · version {file.version}</a>
            : <span>{file.title} · version {file.version} unavailable</span>}
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">No evidence linked.</p>}
      {evidence.data.canAttach && evidence.data.attached.length >= 12 ? <p className="text-sm text-muted-foreground">This draft has the maximum of 12 linked evidence versions.</p> : null}
      {evidence.data.canAttach && evidence.data.attached.length < 12 && evidencePage?.canAttach !== false ? <>
        <p className="text-sm text-muted-foreground">Upload photos or a signed PDF in the <Link className="underline" href={`/app/tenancies/${tenancyId.data}/closeout`}>deposit register</Link>. Attach the scanned version before finalizing.</p>
        {actorId ? <InspectionEvidenceForm key={`${actorId}/${organizationId}/${tenancyId.data}/${record.id}`}
          organizationId={organizationId} tenancyId={tenancyId.data} actorId={actorId} inspectionId={record.id}
          linkedCount={evidence.data.attached.length} initialPage={evidencePage} initialQuery={evidenceSearch}
          requestedVersion={alreadyLinked ? undefined : requestedVersion ?? undefined}
          invalidSelection={query.evidenceVersion !== undefined && !requestedVersion} />
          : <p role="alert" className="text-sm">Sign in again to attach evidence to this inspection.</p>}
      </> : null}
    </section> : null}
    {record && repairs.success && (findings.length || repairs.data.length) ? (
      <section className="space-y-4 rounded-xl border p-4 sm:p-5">
        <h2 className="text-lg font-semibold">Repairs</h2>
        {repairs.data.length ? <ul className="space-y-2">
          {repairs.data.map((repair) => <li key={repair.requestId}>
            <Link className="text-sm underline underline-offset-4" href={`/app/maintenance/${repair.requestId}`}>
              {record.checklist[repair.itemIndex]?.label ?? "Maintenance request"} · {repair.reference}
            </Link>
          </li>)}
        </ul> : null}
        {actorId ? <InspectionRepairForm organizationId={organizationId} actorId={actorId} tenancyId={tenancyId.data}
          inspectionId={record.id} findings={findings} />
          : findings.length ? <p role="alert" className="text-sm">Sign in again to create a repair request.</p> : null}
      </section>
    ) : null}
    {record && notices.success && notices.data.recipients.length && notices.data.entries.length ? (
      <section className="space-y-4 rounded-xl border p-4 sm:p-5">
        <h2 className="text-lg font-semibold">Deposit notices</h2>
        {actorId ? <InspectionDepositNoticeForm organizationId={organizationId} actorId={actorId} tenancyId={tenancyId.data}
          inspectionId={record.id} options={notices.data} />
          : <p role="alert" className="text-sm">Sign in again to share a deposit notice.</p>}
      </section>
    ) : null}
    {appointments.success ? <InspectionAppointmentPanel key={`${organizationId}/${actorId ?? "unverified"}/${tenancyId.data}`}
      organizationId={organizationId} actorId={actorId ?? null} tenancyId={tenancyId.data}
      record={record} appointments={appointments.data} pageIsOlder={appointmentCursor.success} />
      : appointmentResult && appointmentResult.error?.code !== "PGRST202"
        ? <p role="alert">Inspection appointments could not be loaded.</p> : null}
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
