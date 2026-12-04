import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { LegacyRentalQueueLink } from "@/components/rentals/legacy-queue-link";
import { rentalQueueInput } from "@/lib/data/queue-cursor";
import { getProfessionalApplicationPreparationAccess, getRentalApplicationWorkspace } from "@/lib/data/rental-applications";
import { getRentalEvidenceIntakeStatus, rentalEvidenceEnabled, rentalEvidenceWorklist } from "@/lib/rental-evidence/http";
import { PrivateDocumentIntake } from "@/components/rentals/private-document-intake";
import { ApplicationActions } from "./application-actions";

export const dynamic = "force-dynamic";
const evidenceLabels = {
  draft: "Waiting for applicant documents",
  submitted: "Private review pending",
  changes_requested: "Waiting for applicant changes",
  selected: "Selected for lease preparation",
  declined: "Declined",
  closed: "Closed",
};
const applicationLabels = {
  submitted: "Submitted for review",
  lease_preparation: "Lease preparation",
  withdrawn: "Withdrawn",
  closed: "Closed",
  converted: "Converted to signed tenancy",
};

export default async function RentalApplicationsPage({
  params, searchParams,
}: {
  params: Promise<{ unitId: string }>;
  searchParams?: Promise<{ view?: string; after?: string; ref?: string }>;
}) {
  const [{ unitId }, query] = await Promise.all([params, searchParams]);
  const input = rentalQueueInput(query, "APP");
  const path = `/app/rentals/${unitId}/applications`;
  if (!z.uuid().safeParse(unitId).success) notFound();
  const workspace = await getRentalApplicationWorkspace(unitId, input);
  if (workspace.mode === "unavailable") redirect("/app");
  if (workspace.mode === "not_found") notFound();
  if (workspace.mode === "error") return (
    <p role="alert">Applications could not be loaded. Refresh to retry.</p>
  );
  const [evidence, intake, preparation] = await Promise.all([
    rentalEvidenceWorklist(workspace.organizationId, unitId, workspace.items.map((item) => item.id)),
    workspace.organizationId && !workspace.professional ? getRentalEvidenceIntakeStatus(workspace.organizationId, unitId) : null,
    workspace.organizationId && workspace.professional && workspace.canPrepareApplication
      ? getProfessionalApplicationPreparationAccess(workspace.organizationId, unitId,
        workspace.items.filter((item) => item.status === "lease_preparation").map((item) => item.id))
      : null,
  ]);
  if (!evidence) return <p role="alert">Application progress could not be loaded. Refresh to retry.</p>;
  return (
    <main className="mx-auto max-w-5xl space-y-7">
      <Link href={`/app/rentals/${unitId}`} className="text-sm font-medium text-primary">
        {workspace.professional ? "Back to unit leasing" : "Back to my rental"}
      </Link>
      <header>
        <p className="text-sm font-semibold text-primary">Verified rental applications</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{workspace.unitName}</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          Applicants appear in chronological order only after verifying their email.
          Crecy does not screen, rank, recommend, approve, or reject people automatically.
          You choose whether to prepare a lease.
        </p>
      </header>
      <LegacyRentalQueueLink prefix="application" />
      {input.reference ? (
        <Link href={path} className="text-sm font-semibold text-primary hover:underline">View the full queue</Link>
      ) : (
        <div className="flex flex-wrap items-center gap-4">
          <QueueFilters path={path} view={input.view} filters={[{ value: "open", label: "In progress" }, { value: "history", label: "History" }]} />
          {workspace.mode === "ready" ? <p className="text-sm text-muted-foreground">{workspace.total} in this view</p> : null}
        </div>
      )}

      {intake ? <PrivateDocumentIntake status={intake} /> : null}
      {workspace.mode === "setup" ? (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          Preview workspace. Connect an organization and publish a listing to receive verified applications.
        </p>
      ) : null}
      {!workspace.items.length ? (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <h2 className="font-semibold">{input.view === "history" ? "No application history" : "No applications in progress"}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Applications appear after email verification.
          </p>
        </div>
      ) : (
        <div className="divide-y rounded-xl border bg-card">
          {workspace.items.map((item) => {
            const review = evidence.get(item.id);
            const access = preparation?.get(item.id);
            const label = review?.status === "declined" || (review && item.status === "submitted")
              ? evidenceLabels[review.status] : applicationLabels[item.status];
            const readyForReview = item.status === "submitted" && (!review || review.status === "submitted");
            return (
            <article key={item.id} id={`application-${item.publicReference}`} className="grid scroll-mt-24 gap-4 p-5 target:bg-muted/45 md:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-semibold">{item.firstName} {item.lastName}</h2>
                  <Badge variant={readyForReview ? "success" : "neutral"}>
                    {label}
                  </Badge>
                  <Link className="font-mono text-xs text-primary hover:underline" href={{ pathname: path, query: { ref: item.publicReference } }}>
                    {item.publicReference}
                  </Link>
                </div>
                <p className="mt-2 break-words text-sm text-muted-foreground">{item.email}</p>
                <div className="mt-4 grid gap-2 rounded-lg bg-muted/45 p-4 text-sm sm:grid-cols-2">
                  <p>Desired move-in: <strong>{item.desiredMoveInOn}</strong></p>
                  <p>Advertised rent: <strong>{new Intl.NumberFormat("en-US", {
                    style: "currency", currency: item.currencyCode,
                  }).format(item.rentAmountMinor / 100)}</strong></p>
                  {item.leaseTermText ? <p>Preferred term: {item.leaseTermText}</p> : null}
                  <p className="text-muted-foreground">Received {item.createdAt.slice(0, 10)}</p>
                </div>
                {item.applicantNote ? (
                  <p className="mt-3 whitespace-pre-wrap break-words text-sm">{item.applicantNote}</p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2 md:flex-col md:items-end">
                <Button asChild size="sm" variant="outline">
                  <a href={`mailto:${encodeURIComponent(item.email)}`}>Reply by email</a>
                </Button>
                {rentalEvidenceEnabled() && review?.reviewer && ["submitted", "changes_requested", "selected"].includes(review.status) ? (
                  <Button asChild size="sm" variant="outline"><Link href={`/app/rentals/${unitId}/applications/${item.id}/evidence`}>Review private documents</Link></Button>
                ) : null}
                {(item.status === "submitted" || item.status === "lease_preparation") && (!review || review.status === "selected") ? (
                  <ApplicationActions organizationId={workspace.organizationId ?? ""}
                    applicationId={item.id} initialVersion={item.version}
                    status={item.status} disabled={workspace.mode === "setup"} canPrepare={workspace.canPrepareApplication}
                    canContinue={!workspace.professional || access?.canContinue === true}
                    canIssue={!workspace.professional || access?.canIssue === true} canTakeOver={access?.canTakeOver === true}
                    unitId={unitId} />
                ) : null}
              </div>
            </article>
          ); })}
        </div>
      )}
      <QueuePagination path={path} view={input.view} afterId={input.afterId} nextId={workspace.nextId ?? null} />
    </main>
  );
}
