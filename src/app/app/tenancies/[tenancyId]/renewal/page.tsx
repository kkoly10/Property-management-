import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { getTenancyRenewalDocumentPage } from "@/lib/data/tenancy-renewal";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { tenancyRenewal } from "@/lib/validation/tenancy-renewal";
import { RenewalView } from "./renewal-view";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Lease renewal" };

export default async function TenancyRenewalPage({ params }: { params: Promise<{ tenancyId: string }> }) {
  const id = z.uuid().safeParse((await params).tenancyId);
  if (!id.success) notFound();
  const context = await getOrganizationContext();
  if (context.state !== "active") return <div className="max-w-2xl space-y-4">
    <h1 className="text-3xl font-semibold tracking-tight">Tenancy renewal</h1>
    <p className="text-muted-foreground">Open the tenancy’s workspace to view its renewal terms.</p>
    <Button asChild variant="outline"><Link href="/app/properties">View properties</Link></Button>
  </div>;

  const supabase = await createClient();
  const organizationId = context.active.organizationId;
  const [{ data, error }, auth] = await Promise.all([
    supabase.rpc("get_tenancy_renewal_summary", { p_organization_id: organizationId, p_tenancy_id: id.data }),
    supabase.auth.getUser(),
  ]);
  if (error?.code === "P0002" || error?.code === "42501") notFound();
  const renewal = tenancyRenewal.safeParse(data);
  if (error || !renewal.success || renewal.data.tenancyId !== id.data) return <div className="max-w-2xl space-y-4">
    <h1 className="text-3xl font-semibold tracking-tight">Tenancy renewal</h1>
    <p role="alert" className="text-muted-foreground">The renewal record is temporarily unavailable.</p>
    <Button asChild variant="outline"><Link href={`/app/tenancies/${id.data}/closeout`}>Return to tenancy</Link></Button>
  </div>;
  const actorId = !auth.error && auth.data.user ? auth.data.user.id : null;
  const canBrowse = actorId && renewal.data.canSchedule && !renewal.data.renewals.some(({ state }) => state === "scheduled");
  const documents = canBrowse ? await getTenancyRenewalDocumentPage(supabase, organizationId, id.data) : null;
  return <div className="space-y-4">
    <Button asChild variant="ghost"><Link href={`/app/tenancies/${id.data}`}>Back to tenancy</Link></Button>
    <RenewalView key={`${actorId}/${organizationId}/${id.data}`}
      record={renewal.data} organizationId={organizationId} actorId={actorId}
      initialDocumentPage={documents?.mode === "ready" ? documents.page : null} />
  </div>;
}
