import Link from "next/link";
import { ArrowRight, CircleAlert, Download, FileCheck2, ShieldCheck } from "lucide-react";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getOperatorOwnerStatementPreparationPage, ownerStatementPreparationAnchor, ownerStatementPreparationCursor } from "@/lib/data/owner-statements";
import { InviteOwnerButton } from "./invite-owner-button";
import { getActiveOrganizationId } from "@/lib/organization/context";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

const statementsPath = "/app/owner-statements";
const money = (amountMinor: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);
const dateLabel = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString();

export const metadata: Metadata = { title: "Owner statements" };

export default async function OwnerStatementsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const after = ownerStatementPreparationCursor(query.after);
  const page = await getOperatorOwnerStatementPreparationPage(organizationId, after);
  const invalidCursor = Boolean(query.after && !after) || page.invalidCursor;

  return <div className="space-y-6">
    <div><p className="text-sm text-muted-foreground">Owner accounting</p><h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Owner statements</h1><p className="mt-2 text-sm text-muted-foreground">Calculate from posted ledger entries, review the owner allocation, and create an immutable snapshot.</p></div>
    {page.mode === "setup" && <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Statement preview</AlertTitle><AlertDescription>This sample stays read-only until Supabase is connected.</AlertDescription></Alert>}
    {page.mode === "error" && <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Owner statements unavailable</AlertTitle><AlertDescription>{page.requestId ? `Refresh and try again. Request ${page.requestId}.` : "Select a workspace to see its owner statements."}</AlertDescription></Alert>}
    {page.mode !== "error" && invalidCursor && <Alert variant="info">
      <AlertTitle>Statement preparation page unavailable</AlertTitle>
      <AlertDescription><Link className="font-semibold underline" href={statementsPath}>Return to the first page</Link> to see current owner/property relationships.</AlertDescription>
    </Alert>}
    {page.mode !== "error" && !invalidCursor && <Card>
      <CardHeader>
        <CardTitle>Statement preparation</CardTitle>
        <CardDescription>{page.total} {page.total === 1 ? "owner/property relationship" : "owner/property relationships"}. Only properties where you have both owner and finance management access appear here.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {page.items.length ? <div className="divide-y">
          {page.items.map((owner) => <article key={`${owner.ownerEntityId}:${owner.propertyId}`} className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="info">{owner.currencyCode}</Badge>
                <span className="text-xs text-muted-foreground">Interest effective {dateLabel(owner.effectiveFrom)}{owner.effectiveTo ? ` – ${dateLabel(owner.effectiveTo)}` : ""}</span>
              </div>
              <h2 className="mt-2 font-semibold">{owner.ownerName}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{owner.propertyName}</p>
              {owner.latestStatement ? <p className="mt-3 flex items-center gap-2 text-sm">
                <FileCheck2 className="h-4 w-4 text-emerald-600" />
                <span>Latest: {dateLabel(owner.latestStatement.periodStart)} – {dateLabel(owner.latestStatement.periodEnd)} · v{owner.latestStatement.versionNumber} · <span className="font-medium">{money(owner.latestStatement.netOwnerPositionMinor, owner.currencyCode)}</span></span>
              </p> : <p className="mt-3 text-sm text-muted-foreground">No finalized statements yet.</p>}
              <p className="mt-2 text-sm text-muted-foreground">Owner payable <span className="font-mono font-semibold text-foreground">{money(owner.ownerPayableMinor, owner.currencyCode)}</span>
                {owner.latestStatement && <> · available on latest statement <span className="font-mono font-semibold text-foreground">{money(owner.latestStatement.availableToRemitMinor, owner.currencyCode)}</span></>}
              </p>
            </div>
            <div className="flex flex-col items-end gap-2">
              {!owner.settlementOnly && owner.inviteHere && <InviteOwnerButton ownerEntityId={owner.ownerEntityId} organizationId={owner.organizationId}
                email={owner.email} invitationState={owner.invitationState} invitationDelivery={owner.invitationDelivery} disabled={page.mode !== "ready"} />}
              <div className="flex gap-2">
                {owner.latestStatement && <Button asChild size="sm" variant="ghost"><a href={`/api/v1/owner-statements/${owner.latestStatement.statementSnapshotId}/export`}><Download className="h-4 w-4" />CSV</a></Button>}
                <Button asChild size="sm" variant="outline">
                  <Link href={`${statementsPath}/${owner.ownerEntityId}?propertyId=${owner.propertyId}`}>{owner.settlementOnly ? "Review settlement" : "Manage statement"} <ArrowRight className="h-4 w-4" /></Link>
                </Button>
              </div>
            </div>
          </article>)}
        </div> : <p className="px-5 py-12 text-center text-sm text-muted-foreground">
          {after ? "No owner/property relationships on this page." : "No owner/property relationships are ready for statement preparation."}
        </p>}
        {page.mode === "ready" && <QueuePagination path={statementsPath} view="all"
          afterId={after ? ownerStatementPreparationAnchor(after) : null} nextId={page.next ? ownerStatementPreparationAnchor(page.next) : null} />}
      </CardContent>
    </Card>}
  </div>;
}
