import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { reservationReleaseState } from "@/lib/tenancies/move-in-state";
import { tenancyCloseout } from "@/lib/validation/tenancy-closeout";
import { tenancyDeposit } from "@/lib/validation/tenancy-deposit";
import { tenancyMoveOutSchema } from "@/lib/validation/move-out";
import { DepositRegister } from "./deposit-register";
import { MoveOutPanel } from "./move-out-panel";
import { TenancyCloseoutView } from "./tenancy-closeout-view";
import type { Metadata } from "next";

const directLease = z.object({
  unit_id: z.uuid(),
  leases: z.object({ signed_document_version_id: z.uuid() }),
});

const recordedPdf = z.object({
  document_id: z.uuid(),
  documents: z.object({ unit_id: z.uuid().nullable() }),
});

export const metadata: Metadata = { title: "Close out a tenancy" };

export default async function TenancyCloseoutPage({ params }: { params: Promise<{ tenancyId: string }> }) {
  const tenancyId = z.uuid().safeParse((await params).tenancyId);
  if (!tenancyId.success) notFound();
  const context = await getOrganizationContext();

  if (context.state !== "active") {
    return <section className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">Tenancy closeout</h1>
      <p className="text-muted-foreground">
        {context.state === "setup"
          ? "An authorized operator can plan a handback, record returned possession, and review the tenancy’s ledger here."
          : "Open the workspace for this tenancy to view its closeout."}
      </p>
      <Button asChild variant="outline"><Link href="/app/properties">View properties</Link></Button>
    </section>;
  }

  const supabase = await createClient();
  const rpcScope = {
    p_organization_id: context.active.organizationId,
    p_tenancy_id: tenancyId.data,
  };
  const [{ data, error }, deposit, release, moveOutResult] = await Promise.all([
    supabase.rpc("get_tenancy_closeout", rpcScope),
    supabase.rpc("get_tenancy_deposit", rpcScope),
    supabase.rpc("get_tenancy_reservation_release", rpcScope),
    supabase.rpc("get_tenancy_move_out", rpcScope),
  ]);
  if (error?.code === "P0002" || error?.code === "42501") notFound();

  const closeout = tenancyCloseout.safeParse(data);
  if (error || !closeout.success || closeout.data.tenancyId !== tenancyId.data) {
    return <section className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">Tenancy closeout</h1>
      <p role="alert" className="text-muted-foreground">The tenancy is temporarily unavailable. Refresh and try again.</p>
      <Button asChild variant="outline"><Link href="/app/properties">View properties</Link></Button>
    </section>;
  }

  const organizationId = context.active.organizationId;
  const register = tenancyDeposit.safeParse(deposit.data);
  const mayManageDeposit = !deposit.error && register.success && register.data.tenancyId === closeout.data.tenancyId && register.data.canManage;
  const mayRecordHandback = closeout.data.canManage && closeout.data.state !== "returned"
    && closeout.data.tenancyStatus !== "closed" && closeout.data.tenancyStatus !== "scheduled";
  const [lease, auth] = await Promise.all([
    supabase.from("tenancies")
      .select("unit_id,leases!tenancies_lease_id_fkey!inner(signed_document_version_id)")
      .eq("organization_id", organizationId).eq("id", tenancyId.data).eq("property_id", closeout.data.propertyId)
      .eq("leases.organization_id", organizationId).eq("leases.source", "operator_supplied").is("leases.supersedes_lease_id", null)
      .maybeSingle(),
    mayRecordHandback || mayManageDeposit ? supabase.auth.getUser() : null,
  ]);
  const actorId = auth?.error ? null : auth?.data.user?.id ?? null;
  const pinned = directLease.safeParse(lease.error ? null : lease.data);
  const versionId = pinned.success ? pinned.data.leases.signed_document_version_id : null;
  const version = versionId ? await supabase.from("document_versions")
    .select("document_id,documents!document_versions_document_id_fkey!inner(unit_id)")
    .eq("organization_id", organizationId).eq("id", versionId)
    .eq("upload_status", "clean").eq("mime_type", "application/pdf").eq("storage_bucket", "private-documents")
    .eq("documents.organization_id", organizationId).eq("documents.tenancy_id", tenancyId.data)
    .eq("documents.property_id", closeout.data.propertyId)
    .maybeSingle() : null;
  const pdf = recordedPdf.safeParse(version?.error ? null : version?.data);
  const pdfHref = versionId && pinned.success && pdf.success
    && (pdf.data.documents.unit_id === null || pdf.data.documents.unit_id === pinned.data.unit_id)
    ? `/api/v1/documents/${pdf.data.document_id}/download?versionId=${versionId}` : null;

  const releaseReceipt = reservationReleaseState.safeParse(release.data);
  // Absent until the move-out migration is applied; the panel simply stays hidden then.
  const moveOut = moveOutResult.error ? null : tenancyMoveOutSchema.safeParse(moveOutResult.data).data ?? null;
  return <div className="max-w-3xl space-y-6">
    <Button asChild variant="ghost"><Link href={`/app/tenancies/${tenancyId.data}`}>Back to tenancy</Link></Button>
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="outline"><Link href={`/app/tenancies/${tenancyId.data}/move-in`}>Move-in handover</Link></Button>
      <Button asChild variant="outline"><Link href={`/app/tenancies/${tenancyId.data}/inspections`}>Condition inspections</Link></Button>
      {pdfHref && <Button asChild variant="outline"><a href={pdfHref}>Download recorded lease PDF</a></Button>}
    </div>
    <TenancyCloseoutView key={`${organizationId}/${closeout.data.tenancyId}`} closeout={closeout.data} organizationId={organizationId}
      handbackActorId={mayRecordHandback ? actorId : null} reservationReleased={releaseReceipt.success && Boolean(releaseReceipt.data.releasedAt)} />
    {!deposit.error && register.success && register.data.tenancyId === closeout.data.tenancyId
      ? <DepositRegister key={`${organizationId}/${actorId ?? "read"}/${register.data.tenancyId}`}
        register={register.data} organizationId={organizationId} actorId={actorId}
        property={{ id: closeout.data.propertyId, name: closeout.data.propertyName }} />
      : deposit.error?.code !== "P0002" && deposit.error?.code !== "42501" && closeout.data.accounting
        ? <p role="status" className="text-sm text-muted-foreground">The security deposit register is temporarily unavailable.</p>
        : null}
    {moveOut && moveOut.tenancyId === closeout.data.tenancyId ? <MoveOutPanel moveOut={moveOut} organizationId={organizationId} /> : null}
  </div>;
}
