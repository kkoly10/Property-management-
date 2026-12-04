import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { RentalListingForm } from "./listing-form";
import { getRentalListingWorkspace } from "@/lib/data/rental-listings";
import { hostConfig } from "@/lib/runtime/host";
import { getRentalEvidenceIntakeStatus } from "@/lib/rental-evidence/http";
import { PrivateDocumentIntake } from "@/components/rentals/private-document-intake";

export const dynamic = "force-dynamic";

export default async function RentalListingManagementPage({
  params,
}: {
  params: Promise<{ unitId: string }>;
}) {
  const { unitId } = await params;
  if (!z.uuid().safeParse(unitId).success) notFound();
  const workspace = await getRentalListingWorkspace(unitId);
  if (workspace.mode === "unavailable") redirect("/app");
  if (workspace.mode === "not_found") notFound();
  if (workspace.mode === "error") {
    return <p role="alert">This listing workspace could not be loaded. Refresh to try again.</p>;
  }
  const preview = workspace.mode === "setup";
  const intake = workspace.canApply && workspace.organizationId ? await getRentalEvidenceIntakeStatus(workspace.organizationId, unitId) : null;
  const shareOrigin = `https://${hostConfig().rentals}`;
  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-primary">
        <Link href={`/app/rentals/${unitId}`}>{workspace.canApply ? "Back to my rental" : "Back to unit leasing"}</Link>
        <Link href={`/app/rentals/${unitId}/inquiries`}>View verified questions</Link>
        <Link href={`/app/rentals/${unitId}/tours`}>View tour requests</Link>
        {workspace.canApply ? <Link href={`/app/rentals/${unitId}/applications`}>View verified applications</Link> : null}
      </div>
      <header className="max-w-3xl">
        <p className="text-sm font-semibold text-primary">Shareable rental listing</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Find a renter without waiting for marketplace traffic</h1>
        <p className="mt-3 text-base leading-7 text-muted-foreground">
          Publish a listing to share its link with renters. You can then choose to include it in Crecy search.
        </p>
      </header>
      {intake ? <PrivateDocumentIntake status={intake} /> : null}
      <RentalListingForm
        key={workspace.listing?.id ?? "new-listing"}
        organizationId={workspace.organizationId ?? "00000000-0000-4000-8000-000000000001"}
        unitId={unitId}
        unitName={preview ? "Sample basement apartment" : workspace.unitName}
        currencyCode={workspace.currencyCode}
        initialListing={workspace.listing}
        initialPhotos={workspace.photos}
        shareOrigin={shareOrigin}
        canApply={workspace.canApply}
        disabled={preview}
      />
    </div>
  );
}
