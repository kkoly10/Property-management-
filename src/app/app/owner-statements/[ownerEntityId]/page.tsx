import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CircleAlert, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getOperatorOwnerStatementContext, getOwnerRemittanceStatementSeries, type OwnerRemittanceStatementSeries } from "@/lib/data/owner-statements";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { finalizedStatementHistoryPath } from "@/lib/owner-statements/finalized-statement-history";
import { ownerRemittanceHistoryPath } from "@/lib/owner-statements/remittance-history";
import { OwnerRemittanceForm } from "./owner-remittance-form";
import { OwnerRemittanceStatementOptions } from "./owner-remittance-statement-options";
import { OwnerStatementPreparation } from "./owner-statement-preparation";
import { ManagementFeePanel } from "./management-fee-panel";
import { getPropertyManagementFee } from "@/lib/data/management-fees";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

function previousMonth() {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

export default async function OwnerStatementPreparationPage({
  params,
  searchParams,
}: {
  params: Promise<{ ownerEntityId: string }>;
  searchParams: Promise<{ propertyId?: string; statementId?: string; after?: string }>;
}) {
  const organizationId = await getActiveOrganizationId();
  const [{ ownerEntityId }, query] = await Promise.all([params, searchParams]);
  const workspace = await getOperatorOwnerStatementContext(organizationId, ownerEntityId, query.propertyId);
  const owner = workspace.owner;
  if (workspace.mode === "ready" && !owner) notFound();
  const period = previousMonth();
  const selectionRequested = query.statementId !== undefined;
  const statementId = queueRecordId(query.statementId);
  const afterId = queueCursorId(query.after, "statements");
  const invalidCursor = query.after !== undefined && !afterId;
  const series: OwnerRemittanceStatementSeries = invalidCursor ? { mode: "cursorUnavailable" }
    : workspace.mode === "ready" && owner ? await getOwnerRemittanceStatementSeries(owner, statementId, afterId)
    : { mode: "unavailable" };
  const selected = series.mode === "ready" && series.selected?.statementSnapshotId === statementId ? series.selected : null;
  const statement = selectionRequested ? selected : owner?.latestStatement ?? null;
  const reviewAuth = workspace.mode === "ready" && owner && owner.organizationId === organizationId && (!owner.settlementOnly || statement)
    ? await createClient().then((client) => client.auth.getUser()).catch(() => null) : null;
  const actorId = reviewAuth?.error ? null : reviewAuth?.data.user?.id ?? null;
  const fee = owner && !owner.settlementOnly && workspace.mode !== "error"
    ? await getPropertyManagementFee(owner.organizationId, owner.propertyId, period.start, period.end) : null;
  function settlementHref(id: string | null, cursor?: string | null) {
    const search = new URLSearchParams({ propertyId: owner?.propertyId ?? "" });
    if (id) search.set("statementId", id);
    if (cursor) search.set("after", `statements.${cursor}`);
    return `/app/owner-statements/${ownerEntityId}?${search}`;
  }

  const settlement = owner ? <div className="space-y-6">
    <OwnerRemittanceStatementOptions series={series} statementId={statementId} afterId={afterId}
      currency={owner.currencyCode} href={settlementHref} />
    <div className="space-y-4 scroll-mt-6" id="owner-remittance">
      <div className="flex flex-wrap gap-4 text-sm font-medium">
        {workspace.mode === "ready" && owner.latestStatement ? <Link className="underline"
          href={finalizedStatementHistoryPath(owner.ownerEntityId, owner.propertyId, owner.accountingBookId)}>Finalized statement history</Link> : null}
        <Link className="underline" href={ownerRemittanceHistoryPath(owner.ownerEntityId, owner.propertyId)}>Remittance history</Link>
        {selectionRequested ? <Link className="underline" href={settlementHref(null)}>Use newest statement</Link> : null}
      </div>
      {selectionRequested && !statement ? <Alert variant="warning">
        <AlertTitle>Selected statement unavailable</AlertTitle>
        <AlertDescription>Choose a current finalized statement before recording this payment.</AlertDescription>
      </Alert> : <>
        {statement && owner.settlementVerificationRequired ? <Alert variant="info"><ShieldCheck className="h-5 w-5" />
          <AlertTitle>Verify to record a payment</AlertTitle>
          <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(settlementHref(statementId))}`}>Verify with your authenticator</Link> to record a payment against this statement.</AlertDescription>
        </Alert> : null}
        <OwnerRemittanceForm key={statement?.statementSnapshotId} owner={owner} actorId={actorId} statement={statement}
          disabled={workspace.mode !== "ready" || owner.settlementVerificationRequired} />
      </>}
    </div>
  </div> : null;

  if (workspace.mode === "ready" && owner?.settlementOnly) {
    return <div className="space-y-6">
      <Button asChild variant="ghost" size="sm"><Link href="/app/owner-statements"><ArrowLeft className="h-4 w-4" />Owner statements</Link></Button>
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Owner settlement</h1>
        <p className="mt-2 text-sm text-muted-foreground">{owner.ownerName} · {owner.propertyName}</p>
      </div>
      {settlement}
    </div>;
  }

  return <div className="space-y-6">
    <Button asChild variant="ghost" size="sm"><Link href="/app/owner-statements"><ArrowLeft className="h-4 w-4" />Owner statements</Link></Button>
    {workspace.mode === "setup" ? <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Statement preview</AlertTitle><AlertDescription>Calculation and finalization are disabled until Supabase is connected.</AlertDescription></Alert> : null}
    {workspace.mode === "error" || !owner ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Statement preparation unavailable</AlertTitle><AlertDescription>Refresh and try again. Request {workspace.requestId}.</AlertDescription></Alert> : <OwnerStatementPreparation
      key={[owner.organizationId, owner.ownerEntityId, owner.propertyId, owner.accountingBookId].join(":")}
      owner={owner} actorId={actorId} defaultPeriodStart={period.start} defaultPeriodEnd={period.end} disabled={workspace.mode !== "ready"} />}
    {owner && fee && (fee.mode === "ready" || fee.mode === "setup")
      ? <ManagementFeePanel key={owner.propertyId} initial={fee.fee} organizationId={owner.organizationId} disabled={fee.mode !== "ready"} /> : null}
    {fee?.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Management fee unavailable</AlertTitle><AlertDescription>Refresh and try again. Request {fee.requestId}.</AlertDescription></Alert> : null}
    {settlement}
  </div>;
}
