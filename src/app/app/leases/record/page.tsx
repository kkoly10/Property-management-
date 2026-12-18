import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, CircleAlert, FileSignature } from "lucide-react";
import { ExistingLeaseForm } from "@/app/app/leases/record/existing-lease-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { z } from "zod";
import { getExistingLeaseOptionsPage } from "@/lib/data/leasing";
import { getSignedAgreementRenters } from "@/lib/data/rental-agreements";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { leaseSourceRequest, resolveLeaseSources, type ReadLeaseSourcePage } from "./lease-source-state";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Record a lease" };

export default async function RecordExistingLeasePage({ searchParams }: {
  searchParams: Promise<{ propertyId?: string | string[]; unitId?: string | string[]; versionId?: string | string[]; agreementId?: string | string[] }>;
}) {
  const [context, query] = await Promise.all([getOrganizationContext(), searchParams]);
  const requested = leaseSourceRequest(query);
  if (context.state === "active" && context.active.customerPath === "self_managing") {
    // A landlord renting their own space sets up the tenancy on the rental itself; a signed lease comes along.
    const signedAgreement = z.uuid().safeParse(query.agreementId);
    redirect(requested.unitId ? `/app/rentals/${requested.unitId}/setup${signedAgreement.success ? `?agreementId=${signedAgreement.data}` : ""}` : "/app/rentals");
  }
  const organizationId = context.active?.organizationId ?? null;
  const options = await getExistingLeaseOptionsPage(organizationId, { kind: "properties", selectedId: requested.propertyId ?? undefined });
  const read: ReadLeaseSourcePage = async (input) => {
    const result = await getExistingLeaseOptionsPage(organizationId, input);
    return result.mode === "ready" || result.mode === "setup" ? result : null;
  };
  const agreementId = z.uuid().safeParse(query.agreementId);
  const signed = organizationId && options.mode === "ready" && agreementId.success
    ? await getSignedAgreementRenters(organizationId, agreementId.data) : null;
  // Only start from the agreement when the page is set up for that exact agreement's unit and signed PDF.
  const signedRenters = signed && signed.propertyId === requested.propertyId && signed.unitId === requested.unitId
    && signed.sourceVersionId === requested.versionId ? signed.lessees : undefined;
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
      <div className="flex items-start gap-4"><span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground"><FileSignature className="h-6 w-6" /></span><div><h1 className="text-3xl font-semibold tracking-[-0.035em]">Record a signed lease</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Add a lease that&apos;s already signed: who lives there, the rent and the dates. Crecy keeps your signed PDF exactly as it is.</p></div></div>
      <Button asChild variant="outline"><Link href="/app/agreements">Send a rental agreement for signing</Link></Button>
      {options.mode === "setup" ? <Alert variant="info"><CircleAlert className="h-5 w-5" /><AlertTitle>Workflow preview</AlertTitle><AlertDescription>Connect Supabase to activate the sample tenancy. Draft fields still demonstrate the complete operator flow.</AlertDescription></Alert> : null}
      {options.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>We couldn&apos;t load your properties</AlertTitle><AlertDescription>Refresh the page to try again.</AlertDescription></Alert> : null}
      {options.mode === "ready" && !options.scopeUnavailable && !options.total ? <Alert><CircleAlert className="h-5 w-5" /><AlertTitle>No property is ready for a lease yet</AlertTitle><AlertDescription>You need an active property with its books set up, and permission to manage leases there.</AlertDescription></Alert> : null}
      <ExistingLeaseForm key={[organizationId, actorId, requested.propertyId, requested.unitId, requested.versionId, signedRenters ? agreementId.data : ""].join("/")}
        organizationId={organizationId} actorId={actorId} initial={initial} requested={requested} preview={preview} signedRenters={signedRenters} />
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
