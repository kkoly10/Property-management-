import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { RentalListingForm } from "./listing-form";
import { getRentalListingWorkspace } from "@/lib/data/rental-listings";
import { hostConfig } from "@/lib/runtime/host";
import { getRentalEvidenceIntakeStatus } from "@/lib/rental-evidence/http";
import { PrivateDocumentIntake } from "@/components/rentals/private-document-intake";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { rentalDetailsPath } from "../../existing-renter-path";
import { rentalListingPath } from "../../listing-path";
import { LISTING_DRAFT_COPY } from "./listing-draft-copy";

export const dynamic = "force-dynamic";

export default async function RentalListingManagementPage({
  params,
  searchParams,
}: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [{ unitId }, query] = await Promise.all([params, searchParams]);
  if (!z.uuid().safeParse(unitId).success) notFound();
  const workspace = await getRentalListingWorkspace(unitId);
  if (workspace.mode === "unavailable") redirect("/app");
  if (workspace.mode === "not_found") notFound();
  const locale = workspace.canApply ? authEntryLocale(query.lang) : "en-US";
  const copy = LISTING_DRAFT_COPY[locale];
  if (workspace.mode === "error") {
    return <div lang={locale} className="space-y-3">
      <p role="alert">{copy.unavailable}</p>
      <a className="text-sm font-medium text-primary underline" href={rentalListingPath(unitId, locale)}>{copy.reload}</a>
    </div>;
  }
  const preview = workspace.mode === "setup";
  const intake = workspace.canApply && workspace.organizationId ? await getRentalEvidenceIntakeStatus(workspace.organizationId, unitId) : null;
  const shareOrigin = `https://${hostConfig().rentals}`;
  return (
    <div lang={locale} className="mx-auto max-w-5xl space-y-8">
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-primary">
        <Link href={rentalDetailsPath(unitId, locale)}>{workspace.canApply ? copy.back : "Back to unit leasing"}</Link>
        <Link href={`/app/rentals/${unitId}/inquiries`}>{copy.verifiedQuestions}</Link>
        <Link href={`/app/rentals/${unitId}/tours`}>{copy.tourRequests}</Link>
        <Link href={`/app/rentals/${unitId}/applications`}>{copy.verifiedApplications}</Link>
      </div>
      <header className="max-w-3xl">
        <p className="text-sm font-semibold text-primary">{copy.label}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{copy.heading}</h1>
        <p className="mt-3 text-base leading-7 text-muted-foreground">{copy.introduction}</p>
      </header>
      {intake ? <PrivateDocumentIntake status={intake} locale={locale} /> : null}
      <RentalListingForm
        key={`${workspace.actorId}:${workspace.organizationId}:${unitId}:${workspace.listing?.id ?? "new-listing"}`}
        organizationId={workspace.organizationId ?? "00000000-0000-4000-8000-000000000001"}
        actorId={workspace.actorId}
        unitId={unitId}
        unitName={preview ? "Sample basement apartment" : workspace.unitName}
        currencyCode={workspace.currencyCode}
        initialListing={workspace.listing}
        initialPhotos={workspace.photos}
        setupNotes={workspace.setupNotes}
        shareOrigin={shareOrigin}
        canApply={workspace.canApply}
        inventoryBlocked={workspace.inventoryBlocked}
        disabled={preview}
        locale={locale}
      />
    </div>
  );
}
