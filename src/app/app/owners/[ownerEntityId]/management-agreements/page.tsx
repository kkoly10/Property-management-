import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { ManagementAgreementEvidenceForm } from "./evidence-form";

export const dynamic = "force-dynamic";

const requestSchema = z.object({ owner: z.uuid(), property: z.uuid(), before: z.uuid().optional(), q: z.string().trim().max(100).default("") });
const agreementSchema = z.object({
  propertyName: z.string(), ownerName: z.string(), managerName: z.string(), bookId: z.uuid(), bookName: z.string(),
  canManage: z.boolean(), hasMfa: z.boolean(), planAllowsRecording: z.boolean(), nextId: z.uuid().nullable(),
  documents: z.array(z.object({ id: z.uuid(), documentId: z.uuid(), title: z.string(), filename: z.string(), sha256: z.string() })),
  interests: z.array(z.object({ id: z.uuid(), startsOn: z.iso.date(), endsOn: z.iso.date().nullable() })),
  records: z.array(z.object({ id: z.uuid(), recordId: z.uuid(), revision: z.number().int().positive(),
    action: z.enum(["recorded", "replaced", "withdrawn"]), bookId: z.uuid(), ownerName: z.string(), managerName: z.string(),
    documentId: z.uuid(), documentVersionId: z.uuid(), signedOn: z.iso.date(), startsOn: z.iso.date(), endsOn: z.iso.date().nullable(),
    reason: z.string().nullable(), current: z.boolean(), fileAvailable: z.boolean(),
  })),
});

export default async function ManagementAgreementsPage({ params, searchParams }: {
  params: Promise<{ ownerEntityId: string }>;
  searchParams: Promise<{ property?: string; before?: string; q?: string; saved?: string }>;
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
    p_before: input.before ?? null, p_query: input.q,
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
      <form className="flex flex-wrap items-end gap-2"><input type="hidden" name="property" value={input.property} />
        <div className="space-y-1"><Label htmlFor="management-pdf-search">Find an uploaded agreement</Label>
          <Input id="management-pdf-search" name="q" maxLength={100} defaultValue={input.q} /></div><Button type="submit" variant="outline">Search</Button>
      </form>
      {register.documents.length ? <ManagementAgreementEvidenceForm
        scope={{ ...scope, recordId: randomUUID(), operationId: randomUUID(), revision: 0 }} action="recorded"
        documents={register.documents} interests={register.interests} /> : <p className="text-sm">No clean matching PDF is available.</p>}
    </section> : null}
    <section className="space-y-3" aria-labelledby="agreement-history"><h2 id="agreement-history" className="text-lg font-semibold">Review history</h2>
      {register.records.length ? <ul className="divide-y rounded-xl border">{register.records.map((entry) => <li key={entry.id} className="space-y-3 p-4 sm:p-5">
        <div><p className="font-medium">Review {entry.revision} · {entry.action}</p>
          <p className="text-sm text-muted-foreground">{entry.ownerName} · {entry.managerName}</p>
          <p className="text-sm">Signed {entry.signedOn}. Effective {entry.startsOn} to {entry.endsOn ?? "ongoing"}.</p>
          {entry.reason ? <p className="mt-1 break-words text-sm">{entry.reason}</p> : null}
          {entry.fileAvailable ? <a className="mt-1 inline-block text-sm underline" href={`/api/v1/documents/${entry.documentId}/download?versionId=${entry.documentVersionId}`}>Download reviewed PDF</a> : <p className="text-sm">Reviewed PDF unavailable.</p>}
        </div>
        {entry.current && entry.action !== "withdrawn" && canEdit ? <div className="space-y-2">
          {canRecord && entry.bookId === register.bookId && register.documents.length ? <details><summary className="cursor-pointer text-sm font-medium">Record a replacement</summary>
            <div className="mt-3"><ManagementAgreementEvidenceForm scope={{ ...scope, recordId: entry.recordId, operationId: randomUUID(), revision: entry.revision }}
              action="replaced" documents={register.documents} interests={register.interests} /></div>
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
