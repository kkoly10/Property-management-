import Link from "next/link";
import { Mail, MessageSquareText } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { LegacyRentalQueueLink } from "@/components/rentals/legacy-queue-link";
import { rentalQueueInput } from "@/lib/data/queue-cursor";
import { getRentalInquiryWorkspace } from "@/lib/data/rental-inquiries";
import { rentalInquiryTopicLabels } from "@/lib/rental-inquiry-topics";
import { FollowUpPanel } from "@/components/operations/follow-up-panel";
import { OperatorRentalConversation } from "@/components/rentals/operator-rental-conversation";
import { InquiryActions } from "./inquiry-actions";

export const dynamic = "force-dynamic";

/** When the question arrived, in the rental's own time zone and labelled with it. */
function received(value: string, timeZone: string) {
  const options = { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" } as const;
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(value));
  }
}

export default async function RentalInquiriesPage({ params, searchParams }: {
  params: Promise<{ unitId: string }>;
  searchParams?: Promise<{ view?: string; after?: string; ref?: string }>;
}) {
  const [{ unitId }, query] = await Promise.all([params, searchParams]);
  const input = rentalQueueInput(query, "INQ");
  const path = `/app/rentals/${unitId}/inquiries`;
  if (!z.uuid().safeParse(unitId).success) notFound();
  const workspace = await getRentalInquiryWorkspace(unitId, input);
  if (workspace.mode === "unavailable") redirect("/app");
  if (workspace.mode === "not_found") notFound();
  if (workspace.mode === "error") {
    return <p role="alert">Rental inquiries could not be loaded. Refresh to try again.</p>;
  }
  const preview = workspace.mode === "setup";

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <Link href={`/app/rentals/${unitId}`} className="text-sm font-medium text-primary">Back to my rental</Link>
      <header className="max-w-3xl">
        <p className="text-sm font-semibold text-primary">Verified rental questions</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{workspace.unitName}</h1>
        <p className="mt-3 text-base leading-7 text-muted-foreground">
          Only questions from people who verified control of their email address appear here.
          This inbox does not score, rank, approve, or reject prospective renters.
        </p>
      </header>
      <LegacyRentalQueueLink prefix="inquiry" />
      {input.reference ? (
        <Link href={path} className="text-sm font-semibold text-primary hover:underline">View the full queue</Link>
      ) : (
        <div className="flex flex-wrap items-center gap-4">
          <QueueFilters path={path} view={input.view} filters={[{ value: "open", label: "Open" }, { value: "history", label: "History" }]} />
          {workspace.mode === "ready" ? <p className="text-sm text-muted-foreground">{workspace.total} in this view</p> : null}
        </div>
      )}

      {preview ? (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          Sample inquiry preview. The person and email below are fictional.
        </p>
      ) : null}
      {workspace.items.length ? (
        <div className="divide-y rounded-xl border bg-card">
          {workspace.items.map((item) => (
            <article key={item.id} id={`inquiry-${item.publicReference}`}
              className="grid scroll-mt-24 gap-5 p-5 target:bg-muted/45 md:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-semibold">{item.firstName} {item.lastName}</h2>
                  <Badge variant={item.status === "open" ? "success" : "neutral"}>{item.status}</Badge>
                  <Link className="font-mono text-xs text-primary hover:underline" href={{ pathname: path, query: { ref: item.publicReference } }}>
                    {item.publicReference}
                  </Link>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Mail aria-hidden="true" className="h-4 w-4" />{item.email}
                  </span>
                  <span>{received(item.createdAt, workspace.timeZone)}</span>
                  {item.topic ? <span>{rentalInquiryTopicLabels[item.topic].en}</span> : null}
                </div>
                <div className="mt-4 flex items-start gap-3 rounded-lg bg-muted/45 p-4">
                  <MessageSquareText aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  <p className="whitespace-pre-wrap break-words text-sm leading-6">{item.question}</p>
                </div>
                {workspace.organizationId && !preview ? (
                  <>
                    <OperatorRentalConversation organizationId={workspace.organizationId} kind="inquiry" id={item.id} />
                    {input.reference ? <FollowUpPanel organizationId={workspace.organizationId} kind="inquiry" resourceId={item.id} /> : null}
                  </>
                ) : null}
              </div>
              <div className="flex shrink-0 flex-row gap-2 md:flex-col md:items-end">
                <Button asChild size="sm" variant="outline">
                  <a href={`mailto:${encodeURIComponent(item.email)}`}>Reply by email</a>
                </Button>
                {item.status === "open" ? (
                  <InquiryActions
                    organizationId={workspace.organizationId ?? ""}
                    inquiryId={item.id}
                    initialVersion={item.version}
                    disabled={preview}
                  />
                ) : null}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <h2 className="font-semibold">{input.view === "history" ? "No closed questions" : "No open questions"}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Questions appear here only after the renter verifies their email.
          </p>
        </div>
      )}
      <QueuePagination path={path} view={input.view} afterId={input.afterId} nextId={workspace.nextId ?? null} />
    </div>
  );
}
