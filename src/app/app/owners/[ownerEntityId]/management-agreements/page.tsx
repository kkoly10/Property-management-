import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getManagementAgreementOptionsPage } from "@/lib/data/management-agreement-options";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { ManagementAgreementEvidenceForm } from "./evidence-form";
import { evidencePickerState, type EvidencePickerState } from "./evidence-picker-state";

export const dynamic = "force-dynamic";

const requestSchema = z.object({ owner: z.uuid(), property: z.uuid(), before: z.uuid().optional(), q: z.string().trim().max(100).default("") });
const agreementSchema = z.object({
  propertyName: z.string(), ownerName: z.string(), managerName: z.string(), bookId: z.uuid(), bookName: z.string(),
  canManage: z.boolean(), hasMfa: z.boolean(), planAllowsRecording: z.boolean(), nextId: z.uuid().nullable(),
  interests: z.array(z.object({ id: z.uuid(), startsOn: z.iso.date(), endsOn: z.iso.date().nullable() })),
  records: z.array(z.object({ id: z.uuid(), recordId: z.uuid(), revision: z.number().int().positive(),
    action: z.enum(["recorded", "replaced", "withdrawn"]), bookId: z.uuid(), ownerName: z.string(), managerName: z.string(),
    documentId: z.uuid(), documentVersionId: z.uuid(), signedOn: z.iso.date(), startsOn: z.iso.date(), endsOn: z.iso.date().nullable(),
    reason: z.string().nullable(), current: z.boolean(), fileAvailable: z.boolean(),
  })),
});

export default async function ManagementAgreementsPage({ params, searchParams }: {
  params: Promise<{ ownerEntityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ ownerEntityId }, query] = await Promise.all([params, searchParams]);
  const ownerPath = `/app/owners/${ownerEntityId}`;
  if (!getPublicSupabaseConfig()) {
    if (ownerEntityId !== "b0000000-0000-4000-8000-000000000001") notFound();
    return <div className="space-y-4">
      <Link className="text-sm underline" href={ownerPath}>Back to owner</Link>
      <h1 className="text-3xl font-semibold">Management agreements</h1>
      <p className="text-sm text-muted-foreground">Reviewed agreements appear here in a connected workspace.</p>
    </div>;
  }
  const parsed = requestSchema.safeParse({ owner: ownerEntityId, property: query.property, before: query.before, q: query.q });
  if (!parsed.success) notFound();
  const organizationId = await getActiveOrganizationId();
  if (!organizationId) notFound();
  const input = parsed.data;
  const supabase = await createClient();
  const response = await supabase.rpc("get_management_agreement_evidence", {
    p_organization_id: organizationId, p_property_id: input.property, p_owner_entity_id: input.owner,
    p_before: input.before ?? null, p_query: "",
  });
  if (response.error?.code === "42501" || (!response.error && !response.data)) notFound();
  const result = agreementSchema.safeParse(response.data);
  if (response.error || !result.success) return <div className="space-y-4">
    <Link className="text-sm underline" href={ownerPath}>Back to owner</Link><h1 className="text-2xl font-semibold">Management agreements</h1>
    <p role="alert">The agreement register is currently unavailable.</p>
  </div>;
  const register = result.data;
  const scope = { organizationId, propertyId: input.property, ownerId: input.owner, bookId: register.bookId };
  const canEdit = register.canManage && register.hasMfa;
  const canRecord = canEdit && register.planAllowsRecording;
  const next = new URLSearchParams({ property: input.property, q: input.q, before: register.nextId ?? "" });
  const replacementTarget = queueRecordId(query.replaceReview);
  const replaceable = canRecord ? register.records.filter((entry) => entry.current && entry.action !== "withdrawn" && entry.bookId === register.bookId) : [];
  const focusedReplacement = replaceable.find((entry) => entry.id === replacementTarget);
  const recordPicker = evidencePickerState(query, "recorded");
  const defaultReplacementPicker = evidencePickerState({}, "replaced");
  const replacementPicker = evidencePickerState(query, "replaced");
  async function readPicker({ query, afterId, selectedId, invalidCursor }: EvidencePickerState) {
    const result = await getManagementAgreementOptionsPage(scope, { query, afterId, selectedId });
    if (result.mode !== "ready") return null;
    return invalidCursor ? { ...result, invalidCursor: true, items: [], nextId: null } : result;
  }
  const initialRecordPage = canRecord ? readPicker(recordPicker) : null;
  const [recordPage, defaultReplacementPage, replacementPage] = await Promise.all([
    initialRecordPage,
    replaceable.some(({ id }) => id !== replacementTarget)
      ? (recordPicker.query || recordPicker.afterId || recordPicker.selectedId || recordPicker.invalidCursor
        ? readPicker(defaultReplacementPicker) : initialRecordPage) : null,
    focusedReplacement ? readPicker(replacementPicker) : null,
  ]);
  return <div className="max-w-4xl space-y-6">
    <Link className="text-sm underline" href={ownerPath}>Back to owner</Link>
    <header className="space-y-2"><h1 className="text-3xl font-semibold">Management agreements</h1>
      <p className="text-muted-foreground">{register.propertyName} · {register.bookName}</p>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div><dt className="font-medium">Property owner</dt><dd>{register.ownerName}</dd></div>
        <div><dt className="font-medium">Management entity</dt><dd>{register.managerName}</dd></div>
      </dl>
    </header>
    {register.records.some(({ id }) => id === query.saved) ? <p role="status" className="rounded-lg border p-3">Agreement evidence saved.</p> : null}
    {register.canManage && !register.hasMfa ? <p className="text-sm">Verify with your authenticator to record or withdraw a review.</p> : null}
    {canRecord ? <section className="space-y-4 rounded-xl border p-4 sm:p-5">
      <h2 className="text-lg font-semibold">Record an externally signed agreement</h2>
      <p className="text-sm text-muted-foreground">Upload a signed management agreement PDF to this property in <Link className="underline" href="/app/documents">Documents</Link>. Record it after scanning completes.</p>
      <ManagementAgreementEvidenceForm key={JSON.stringify([organizationId, input.owner, input.property, register.bookId, recordPicker])}
        scope={{ ...scope, recordId: randomUUID(), operationId: randomUUID(), revision: 0 }} action="recorded"
        initialPage={recordPage} pickerState={recordPicker} interests={register.interests} />
    </section> : null}
    <section className="space-y-3" aria-labelledby="agreement-history"><h2 id="agreement-history" className="text-lg font-semibold">Review history</h2>
      {canRecord && query.replaceReview !== undefined && !focusedReplacement ? <p role="status" className="text-sm text-muted-foreground">That review is unavailable for replacement on this page. Open a current review to continue.</p> : null}
      {register.records.length ? <ul className="divide-y rounded-xl border">{register.records.map((entry) => <li key={entry.id} className="space-y-3 p-4 sm:p-5">
        <div><p className="font-medium">Review {entry.revision} · {entry.action}</p>
          <p className="text-sm text-muted-foreground">{entry.ownerName} · {entry.managerName}</p>
          <p className="text-sm">Signed {entry.signedOn}. Effective {entry.startsOn} to {entry.endsOn ?? "ongoing"}.</p>
          {entry.reason ? <p className="mt-1 break-words text-sm">{entry.reason}</p> : null}
          {entry.fileAvailable ? <a className="mt-1 inline-block text-sm underline" href={`/api/v1/documents/${entry.documentId}/download?versionId=${entry.documentVersionId}`}>Download reviewed PDF</a> : <p className="text-sm">Reviewed PDF unavailable.</p>}
        </div>
        {entry.current && entry.action !== "withdrawn" && canEdit ? <div className="space-y-2">
          {canRecord && entry.bookId === register.bookId ? <details open={entry.id === focusedReplacement?.id || undefined}><summary className="cursor-pointer text-sm font-medium">Record a replacement</summary>
            <div className="mt-3"><ManagementAgreementEvidenceForm key={JSON.stringify(entry.id === focusedReplacement?.id ? replacementPicker : defaultReplacementPicker)}
              scope={{ ...scope, recordId: entry.recordId, operationId: randomUUID(), revision: entry.revision }}
              action="replaced" reviewId={entry.id} initialPage={entry.id === focusedReplacement?.id ? replacementPage : defaultReplacementPage}
              pickerState={entry.id === focusedReplacement?.id ? replacementPicker : defaultReplacementPicker} interests={register.interests} /></div>
          </details> : null}
          <details><summary className="cursor-pointer text-sm font-medium">Withdraw the current review</summary>
            <div className="mt-3"><ManagementAgreementEvidenceForm scope={{ ...scope, bookId: entry.bookId, recordId: entry.recordId,
              operationId: randomUUID(), revision: entry.revision }} action="withdrawn" /></div>
          </details>
        </div> : null}
      </li>)}</ul> : <p className="text-sm text-muted-foreground">No reviewed agreements have been recorded for this property owner.</p>}
      {register.nextId ? <Link className="inline-block text-sm underline" href={`${ownerPath}/management-agreements?${next}`}>Earlier reviews</Link> : null}
    </section>
  </div>;
}
