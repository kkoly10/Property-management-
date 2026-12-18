import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Building2, CircleAlert, Mail, Phone, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getOperatorOwnerDetail } from "@/lib/data/owners";
import { getOperatorOwnerStatementContext } from "@/lib/data/owner-statements";
import { InviteOwnerButton } from "../../owner-statements/invite-owner-button";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { ownershipSetupHref } from "@/lib/organization/ownership-setup";
import { ordinaryOwnersHref, OwnershipSetupNotice, readOwnershipSetupGuide, type OwnershipSetupQuery } from "../ownership-setup-guide";
import { AddInterestForm } from "./add-interest-form";
import { getVerifiedOwnerReviewActorId } from "../review-actor";

export const dynamic = "force-dynamic";

const shareFormat = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 6 });

export default async function OperatorOwnerDetailPage({ params, searchParams }: {
  params: Promise<{ ownerEntityId: string }>;
  searchParams?: Promise<OwnershipSetupQuery>;
}) {
  const [{ ownerEntityId }, organizationId, query] = await Promise.all([params, getActiveOrganizationId(), searchParams ?? {}]);
  const setup = await readOwnershipSetupGuide(organizationId, query);
  if (setup.mode === "unavailable") return <OwnershipSetupNotice locale={setup.locale} />;
  const detail = await getOperatorOwnerDetail(organizationId, ownerEntityId);
  const recorded = setup.mode === "ineligible" && detail.mode === "ready" && detail.owner
    ? detail.interests.find((interest) => interest.propertyId === setup.propertyId) : undefined;
  if (setup.mode === "ineligible" && !recorded) return <OwnershipSetupNotice locale={setup.locale} />;
  if (detail.mode === "ready" && !detail.owner) notFound();
  const owner = detail.owner;
  // Portal access belongs to the owner, not to one property, so any recorded holding gives the
  // invitation state. Settlement-only owners never get a portal.
  const holdingId = detail.mode === "ready" ? detail.interests[0]?.propertyId : undefined;
  const portal = owner && holdingId ? await getOperatorOwnerStatementContext(organizationId, ownerEntityId, holdingId) : null;
  const portalOwner = portal?.mode === "ready" && portal.owner && !portal.owner.settlementOnly ? portal.owner : null;
  const disabled = detail.mode !== "ready" || !organizationId;
  const guided = setup.mode === "ready" ? setup : null;
  const showForm = setup.mode === "ordinary" || (guided && owner?.status === "active" && !disabled);
  const actorId = showForm && owner && !disabled ? await getVerifiedOwnerReviewActorId() : null;
  const backHref = guided ? ownershipSetupHref("/app/owners", guided.target, guided.locale) : ordinaryOwnersHref(setup.locale);

  return <div className="space-y-6">
    <div><Link href={backHref} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden="true" className="h-4 w-4" />All owners</Link></div>
    {guided ? <OwnershipSetupNotice locale={guided.locale} propertyName={guided.target.propertyName} /> : null}
    {recorded ? <OwnershipSetupNotice locale={setup.locale} propertyName={recorded.propertyName} recorded /> : null}
    {detail.mode === "setup" ? <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Owner preview</AlertTitle><AlertDescription>This sample shows an owner until Supabase is connected.</AlertDescription></Alert> : null}
    {detail.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Owner unavailable</AlertTitle><AlertDescription>Refresh and try again. Request {detail.requestId}.</AlertDescription></Alert> : null}
    {owner ? <>
      <div><div className="flex flex-wrap items-center gap-2"><h1 className="text-3xl font-semibold tracking-[-0.035em]">{owner.displayName}</h1><Badge variant="neutral">{owner.entityType}</Badge>{owner.status !== "active" ? <Badge variant="warning">{owner.status}</Badge> : null}</div>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">{owner.email ? <span className="flex items-center gap-1.5"><Mail aria-hidden="true" className="h-3.5 w-3.5" />{owner.email}</span> : null}{owner.phoneE164 ? <span className="flex items-center gap-1.5"><Phone aria-hidden="true" className="h-3.5 w-3.5" /><span className="font-mono">{owner.phoneE164}</span></span> : null}</div>
      </div>
      {portalOwner ? <InviteOwnerButton ownerEntityId={ownerEntityId} organizationId={portalOwner.organizationId} email={portalOwner.email}
        invitationState={portalOwner.invitationState} invitationDelivery={portalOwner.invitationDelivery} disabled={disabled} /> : null}
      <Card>
        <CardHeader><CardTitle>Property holdings</CardTitle><CardDescription>The recorded shares and effective dates for this owner.</CardDescription></CardHeader>
        <CardContent className="p-0">
          {detail.interests.length ? <ul className="divide-y">{detail.interests.map((interest) => <li key={interest.ownershipInterestId} className="flex items-center justify-between gap-3 p-5">
            <div className="min-w-0"><div className="flex items-center gap-2"><Building2 aria-hidden="true" className="h-4 w-4 text-muted-foreground" /><h2 className="font-semibold">{interest.propertyName}</h2></div><p className="mt-1 text-sm text-muted-foreground">{interest.effectiveFrom} → {interest.effectiveTo ?? "ongoing"}</p>{!disabled ? <Link className="mt-2 inline-block text-sm underline" href={`/app/owners/${ownerEntityId}/management-agreements?property=${interest.propertyId}`}>Management agreements</Link> : null}</div>
            <span className="font-mono text-lg font-semibold">{shareFormat.format(interest.ownershipFraction)}</span>
          </li>)}</ul> : <p className="px-5 py-12 text-center text-sm text-muted-foreground">No property interests recorded yet.</p>}
        </CardContent>
      </Card>
      {showForm ? <AddInterestForm
        key={guided ? `${guided.target.organizationId}/${guided.target.propertyId}/${ownerEntityId}` : "ordinary"}
        organizationId={organizationId} actorId={actorId} ownerEntityId={ownerEntityId} properties={detail.properties}
        guidedProperty={guided?.target} disabled={disabled} /> : null}
      {guided && owner.status !== "active" ? <Alert variant="warning">
        <AlertTitle>Choose an active owner</AlertTitle>
        <AlertDescription><Link href={backHref} className="underline">Return to the owner directory</Link> to record a share for this property.</AlertDescription>
      </Alert> : null}
    </> : null}
  </div>;
}
