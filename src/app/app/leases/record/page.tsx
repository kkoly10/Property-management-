import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, CircleAlert, FileSignature } from "lucide-react";
import { ExistingLeaseForm } from "@/app/app/leases/record/existing-lease-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getExistingLeaseOptionsPage } from "@/lib/data/leasing";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { leaseSourceRequest, resolveLeaseSources, type ReadLeaseSourcePage } from "./lease-source-state";

export const dynamic = "force-dynamic";

export default async function RecordExistingLeasePage({ searchParams }: {
  searchParams: Promise<{ propertyId?: string | string[]; unitId?: string | string[]; versionId?: string | string[] }>;
}) {
  const [context, query] = await Promise.all([getOrganizationContext(), searchParams]);
  const requested = leaseSourceRequest(query);
  if (context.state === "active" && context.active.customerPath === "self_managing") {
    redirect(requested.unitId ? `/app/rentals/${requested.unitId}/setup` : "/app/rentals");
  }
  const organizationId = context.active?.organizationId ?? null;
  const options = await getExistingLeaseOptionsPage(organizationId, { kind: "properties", selectedId: requested.propertyId ?? undefined });
  const read: ReadLeaseSourcePage = async (input) => {
    const result = await getExistingLeaseOptionsPage(organizationId, input);
    return result.mode === "ready" || result.mode === "setup" ? result : null;
  };
  const [initial, actorId] = await Promise.all([
    resolveLeaseSources(options.mode === "ready" || options.mode === "setup" ? options : null, requested, read),
    options.mode === "ready" ? draftActorId() : null,
  ]);
  const previewPropertyId = options.mode === "setup" ? options.items[0]?.id : undefined;
  const previewUnits = previewPropertyId ? initial.pages.units ?? await read({ kind: "units", propertyId: previewPropertyId }) : null;
  const preview = previewUnits ? { units: previewUnits, documents: Object.fromEntries(await Promise.all(
    previewUnits.items.map(async ({ id, propertyId }) => [id, await read({ kind: "documents", propertyId, unitId: id })] as const),
  )) } : undefined;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <Button asChild variant="ghost"><Link href="/app/residents"><ArrowLeft className="h-4 w-4" />Back to residents</Link></Button>
      <div className="flex items-start gap-4"><span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground"><FileSignature className="h-6 w-6" /></span><div><p className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-primary">Existing lease</p><h1 className="mt-2 text-3xl font-semibold tracking-[-0.035em]">Activate a resident tenancy</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Record the signed agreement and operational terms without generating legal language or changing the source document.</p></div></div>
      <Button asChild variant="outline"><Link href="/app/agreements">Send a rental agreement for signing</Link></Button>
      {options.mode === "setup" ? <Alert variant="info"><CircleAlert className="h-5 w-5" /><AlertTitle>Workflow preview</AlertTitle><AlertDescription>Connect Supabase to activate the sample tenancy. Draft fields still demonstrate the complete operator flow.</AlertDescription></Alert> : null}
      {options.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Lease options unavailable</AlertTitle><AlertDescription>Search again to retry. Request {options.requestId}.</AlertDescription></Alert> : null}
      {options.mode === "ready" && !options.scopeUnavailable && !options.total ? <Alert><CircleAlert className="h-5 w-5" /><AlertTitle>No accessible properties for recording a lease</AlertTitle><AlertDescription>The wizard needs an active property with an open accounting book and lease-management access.</AlertDescription></Alert> : null}
      <ExistingLeaseForm key={[organizationId, actorId, requested.propertyId, requested.unitId, requested.versionId].join("/")}
        organizationId={organizationId} actorId={actorId} initial={initial} requested={requested} preview={preview} />
    </div>
  );
}

async function draftActorId() {
  try {
    const { data, error } = await (await createClient()).auth.getUser();
    return error ? null : data.user?.id ?? null;
  } catch {
    return null;
  }
}
