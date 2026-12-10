import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import { getResidentDirectory } from "@/lib/data/leasing";
import { leaseSetupStateSchema, type LeaseSetupState } from "@/lib/homeowner/lease-state";
import { leaseEpisodeSelectorSchema } from "@/lib/validation/homeowner-lease";
import { LeaseSetupForm } from "./lease-setup-form";
import { LeaseSetupComplete } from "@/components/app/lease-setup-complete";
export const dynamic = "force-dynamic";
export default async function HomeownerLeaseSetupPage({ params, searchParams }: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<{ setupId?: string; applicationId?: string; new?: string }>;
}) {
  const { unitId } = await params;
  const selector = leaseEpisodeSelectorSchema.safeParse(await searchParams);
  if (!z.uuid().safeParse(unitId).success || !selector.success) notFound();
  const startAnother = selector.data.new === "1";
  const workspace = await getRentalWorkspace(unitId);
  if (workspace.mode === "unavailable") redirect("/app");
  if (workspace.mode === "error") return <p role="alert">Your rental setup is unavailable. Please try again.</p>;
  const preview = workspace.mode === "setup" && unitId === "80000000-0000-4000-8000-000000000008";
  const unit = workspace.units.find(row => row.id === unitId);
  const historicalDetail = workspace.mode === "ready" && workspace.organization?.customerPath === "self_managing" && Boolean(selector.data.setupId);
  if (!preview && !unit && !historicalDetail) notFound();
  const professional = workspace.organization?.customerPath === "property_manager";
  if (professional && (!workspace.canPrepareApplication || (!selector.data.setupId && !selector.data.applicationId))) {
    redirect(`/app/rentals/${unitId}/applications`);
  }
  const organizationId = workspace.organization?.organizationId ?? "20000000-0000-4000-8000-000000000002";
  let initial: LeaseSetupState;
  if (preview) initial = { setupId: null, revision: 0, draft: null, result: null, status: "draft", documents: [], currency: "USD",
    localDate: new Date().toISOString().slice(0, 10), propertyId: "10000000-0000-4000-8000-000000000001" };
  else {
    const client = await createClient();
    const { data, error } = await client.rpc("get_homeowner_lease_episode", {
      p_organization_id: organizationId, p_unit_id: unitId,
      p_setup_id: selector.data.setupId ?? null, p_application_id: selector.data.applicationId ?? null, p_new: startAnother,
    });
    const parsed = leaseSetupStateSchema.safeParse(data);
    if (error || !parsed.success) return <p role="alert">This saved setup cannot be loaded. Check your workspace and lease/document access, then try again.</p>;
    initial = parsed.data;
  }
  if (!preview && !unit && !initial.result) notFound();
  const residents = initial.result ? await getResidentDirectory(organizationId, { tenancyId: initial.result.tenancyId }) : null;
  const applicationAgreementHref = professional && workspace.canManageListing && initial.sourceApplicationId
    ? `/app/rentals/${unitId}/applications/${initial.sourceApplicationId}/agreement` : undefined;
  return <div className="mx-auto max-w-4xl space-y-7">
    <Link href={`/app/rentals/${unitId}${professional ? "/applications" : !preview && !unit ? "/setup/history" : ""}`} className="text-sm font-medium text-primary">
      {professional ? "Back to applications" : !preview && !unit ? "Back to rental history" : "Back to my rental"}
    </Link>
    {initial.result ? <LeaseSetupComplete result={initial.result} possessionStatus={initial.possessionStatus} organizationId={organizationId} unitId={unitId} residents={residents?.residents} applicationBound={professional} /> : <>
      <header><h1 className="text-3xl font-semibold tracking-tight">Record a signed rental</h1>
        <p className="mt-3 text-muted-foreground">{unit?.unit_code ?? "Sample basement"} · {initial.currency}. Save a draft to continue from another device.</p></header>
      {preview && <p className="rounded-lg border p-4 text-sm">Preview only. Connect and sign in to your rental workspace to save, upload or activate.</p>}
      <LeaseSetupForm key={initial.setupId ?? (startAnother ? "new" : "initial")} organizationId={organizationId} unitId={unitId}
        initial={initial} disabled={preview} startAnother={startAnother} applicationBound={professional} applicationAgreementHref={applicationAgreementHref} />
    </>}
    {initial.previousSetups?.length ? <section className="space-y-3 border-t pt-5">
      <h2 className="text-lg font-semibold">Other rental setups</h2>
      {workspace.organization?.customerPath === "self_managing" ? (
        <Link className="text-sm font-semibold text-primary hover:underline" href={`/app/rentals/${unitId}/setup/history`}>View rental history</Link>
      ) : null}
      <ul className="space-y-3">
        {initial.previousSetups.map((previous) => <li key={previous.setupId}>
          <Link className="text-sm text-primary underline-offset-4 hover:underline" href={`/app/rentals/${unitId}/setup?setupId=${previous.setupId}`}>
            {previous.householdName} · {previous.startDate} · {previous.possessionStatus.replaceAll("_", " ")}
          </Link>
        </li>)}
      </ul>
    </section> : null}
  </div>;
}
