import Link from "next/link";
import { Building2, ChevronRight, CircleAlert, Landmark, Mail, Phone, ShieldCheck } from "lucide-react";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getOperatorOwnerDirectory, type OperatorOwnerView } from "@/lib/data/owners";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { ownershipSetupHref } from "@/lib/organization/ownership-setup";
import { CreateOwnerForm } from "./create-owner-form";
import { getVerifiedOwnerReviewActorId } from "./review-actor";
import { OwnershipSetupNotice, readOwnershipSetupGuide, type OwnershipSetupQuery } from "./ownership-setup-guide";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
const path = "/app/owners";
const filters = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "history", label: "Inactive or archived" },
] as const satisfies ReadonlyArray<{ value: OperatorOwnerView; label: string }>;

export const metadata: Metadata = { title: "Owners" };

export default async function OperatorOwnersPage({ searchParams }: { searchParams: Promise<OwnershipSetupQuery & { view?: string; after?: string }> }) {
  const [organizationId, params] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const setup = await readOwnershipSetupGuide(organizationId, params);
  if (setup.mode === "unavailable" || setup.mode === "ineligible") return <div className="space-y-6">
    <h1 className="text-3xl font-semibold tracking-[-0.035em]">Owners</h1>
    <OwnershipSetupNotice locale={setup.locale} />
  </div>;
  const view = filters.find((filter) => filter.value === params.view)?.value ?? "all";
  const afterId = queueCursorId(params.after, view);
  const directory = await getOperatorOwnerDirectory(organizationId, view, afterId);
  const disabled = directory.mode !== "ready" || !organizationId;
  const actorId = !disabled ? await getVerifiedOwnerReviewActorId() : null;
  const total = directory.summary[view];
  const guided = setup.mode === "ready" ? setup : null;
  const extraQuery = guided ? { setupWorkspace: guided.target.organizationId, setupProperty: guided.target.propertyId } : undefined;
  const createForm = <CreateOwnerForm key={guided ? `${guided.target.organizationId}/${guided.target.propertyId}` : "ordinary"}
    organizationId={organizationId} actorId={actorId} disabled={disabled} setup={guided ? { ...guided.target, locale: guided.locale } : undefined} />;

  return <div className="space-y-6">
    <div><p className="text-sm text-muted-foreground">Operations</p><h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Owners</h1><p className="mt-2 text-sm text-muted-foreground">The people and entities that own the properties you manage, and their statements and approvals.</p></div>
    {guided ? <OwnershipSetupNotice locale={guided.locale} propertyName={guided.target.propertyName} /> : null}
    {directory.mode === "setup" ? <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Owner preview</AlertTitle><AlertDescription>This sample shows the owner directory until Supabase is connected.</AlertDescription></Alert> : null}
    {directory.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Owners unavailable</AlertTitle><AlertDescription>Try again from the <Link className="underline" href={{ pathname: path, query: { ...extraQuery, view, ...(guided?.locale === "es-MX" ? { lang: guided.locale } : {}) } }}>first page</Link>. Request {directory.requestId}.</AlertDescription></Alert> : null}
    {!guided ? createForm : null}
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Owner directory</CardTitle>
          {guided ? <Link href="#add-owner" className="text-sm font-semibold text-primary underline">Add an owner</Link> : null}
        </div>
        {directory.mode !== "error" ? <CardDescription>{total} {total === 1 ? "owner" : "owners"}.</CardDescription> : null}
        <QueueFilters path={path} view={view} filters={filters} locale={guided?.locale} extraQuery={extraQuery} />
      </CardHeader>
      <CardContent className="p-0">
        {directory.owners.length ? <ul className="divide-y">
          {directory.owners.map((owner) => <li key={owner.ownerEntityId}>
            <Link href={guided && owner.status === "active"
              ? ownershipSetupHref(`${path}/${owner.ownerEntityId}`, guided.target, guided.locale)
              : `${path}/${owner.ownerEntityId}`} className="flex items-center justify-between gap-3 p-5 transition-colors hover:bg-muted/40">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold">{owner.displayName}</h2><Badge variant="neutral">{owner.entityType}</Badge>{owner.status !== "active" ? <Badge variant="warning">{owner.status}</Badge> : null}</div>
                <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                  <span className="flex items-center gap-1.5"><Building2 aria-hidden="true" className="h-3.5 w-3.5" />{owner.propertyCount} {owner.propertyCount === 1 ? "property" : "properties"}</span>
                  {owner.email ? <span className="flex items-center gap-1.5"><Mail aria-hidden="true" className="h-3.5 w-3.5" />{owner.email}</span> : null}
                  {owner.phoneE164 ? <span className="flex items-center gap-1.5"><Phone aria-hidden="true" className="h-3.5 w-3.5" /><span className="font-mono">{owner.phoneE164}</span></span> : null}
                </div>
              </div>
              <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-muted-foreground" />
            </Link>
          </li>)}
        </ul> : directory.mode !== "error" ? <div className="px-5 py-12 text-center"><Landmark aria-hidden="true" className="mx-auto h-6 w-6 text-muted-foreground" /><p className="mt-3 text-sm text-muted-foreground">
          {view === "all" && !afterId ? "No owners yet. Add one, then record the property they hold." : "No owners on this page."}
        </p></div> : null}
        {directory.mode !== "error" ? <QueuePagination path={path} view={view} afterId={afterId} nextId={directory.nextId} locale={guided?.locale} extraQuery={extraQuery} /> : null}
      </CardContent>
    </Card>
    {guided ? <div id="add-owner" className="scroll-mt-24">{createForm}</div> : null}
  </div>;
}
