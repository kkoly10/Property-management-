import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { z } from "zod";
import { FinalStatementView } from "@/components/finance/final-statement-view";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PrintButton } from "@/app/owner/statements/[statementId]/print-button";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { tenancyMoveOutSchema } from "@/lib/validation/move-out";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Final statement" };
export const dynamic = "force-dynamic";

/** The latest issued move-out statement, or a preview of it before it is issued. Print saves a PDF. */
export default async function TenancyFinalStatementPage({ params }: { params: Promise<{ tenancyId: string }> }) {
  const tenancyId = z.uuid().safeParse((await params).tenancyId);
  if (!tenancyId.success) notFound();
  const context = await getOrganizationContext();
  if (context.state !== "active") {
    return <section className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">Final statement</h1>
      <p className="text-muted-foreground">Open the workspace for this tenancy to see its final statement.</p>
      <Button asChild variant="outline"><Link href="/app/properties">View properties</Link></Button>
    </section>;
  }
  const { data, error } = await (await createClient()).rpc("get_tenancy_move_out", {
    p_organization_id: context.active.organizationId, p_tenancy_id: tenancyId.data,
  });
  if (!error && data === null) notFound();
  const moveOut = tenancyMoveOutSchema.safeParse(data);
  const back = <Link href={`/app/tenancies/${tenancyId.data}/closeout`} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground print:hidden">
    <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />Move-out
  </Link>;
  if (error || !moveOut.success || moveOut.data.tenancyId !== tenancyId.data) {
    return <section className="max-w-2xl space-y-4">{back}
      <h1 className="text-3xl font-semibold tracking-tight">Final statement</h1>
      <p role="alert" className="text-muted-foreground">The statement is temporarily unavailable. Refresh and try again.</p>
    </section>;
  }
  const statement = moveOut.data.latestStatement ?? moveOut.data.preview;
  return <div className="max-w-3xl space-y-5">
    <div className="flex items-center justify-between gap-3">{back}{statement ? <PrintButton label="Print or save as PDF" /> : null}</div>
    {!moveOut.data.latestStatement && statement ? <Alert variant="info" className="print:hidden">
      <AlertTitle>Not issued yet</AlertTitle>
      <AlertDescription>This is what the resident would receive today. Issue it from the move-out page to freeze and send it.</AlertDescription>
    </Alert> : null}
    {statement ? <FinalStatementView statement={statement} issued={Boolean(moveOut.data.latestStatement)} />
      : <p className="text-muted-foreground">Record the move-out to prepare a final statement.</p>}
  </div>;
}
