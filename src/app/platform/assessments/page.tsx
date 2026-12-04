import Link from "next/link";
import { z } from "zod";
import { PageHeader } from "@/components/crecy/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getAssessmentQueue } from "@/lib/data/enterprise-assessments";
import { assessmentRegions, assessmentStatuses, assessmentUnitRanges } from "@/lib/validation/enterprise-assessment";
import { AssessmentAccessState } from "./assessment-access-state";

const basePath = "/platform/assessments";
const cursorSchema = z.object({ before: z.iso.datetime({ offset: true }), id: z.uuid() });

export default async function EnterpriseAssessmentQueue({
  searchParams,
}: { searchParams: Promise<{ history?: string; before?: string; id?: string }> }) {
  const query = await searchParams;
  const cursor = cursorSchema.safeParse({ before: query.before, id: query.id });
  const history = query.history === "1";
  const state = await getAssessmentQueue(history, cursor.success ? { createdAt: cursor.data.before, id: cursor.data.id } : null);
  if (state.mode !== "ready") return <AssessmentAccessState mode={state.mode} returnTo={basePath} />;
  const items = state.items.slice(0, 25);
  const last = items.at(-1);
  const nextQuery = new URLSearchParams(last ? { before: last.createdAt, id: last.assessmentId } : {});
  if (history) nextQuery.set("history", "1");

  return (
    <>
      <PageHeader title="Implementation assessments"
        actions={<div className="flex gap-2">
          <Button variant={history ? "ghost" : "default"} asChild><Link href={basePath}>Open</Link></Button>
          <Button variant={history ? "default" : "ghost"} asChild><Link href={`${basePath}?history=1`}>History</Link></Button>
        </div>} />
      {items.length === 0 ? <p className="rounded-md border bg-card p-4 text-sm text-muted-foreground">No {history ? "closed or expired" : "open"} assessments.</p> : (
        <ul className="divide-y rounded-xl border bg-card">
          {items.map((item) => (
            <li key={item.assessmentId} className="grid gap-3 p-4 sm:grid-cols-[1fr_auto] sm:items-center">
              <div>
                <Link prefetch={false} href={`${basePath}/${item.assessmentId}`} className="break-words font-medium text-primary underline-offset-4 hover:underline">
                  {item.companyName}
                </Link>
                <p className="text-sm text-muted-foreground">
                  {assessmentUnitRanges[item.unitRange]} · {item.regions.map((region) => assessmentRegions[region]).join(", ")}
                </p>
                <p className="text-sm text-muted-foreground">Assigned to {item.assignedTo ?? "no one"}</p>
              </div>
              <Badge variant="neutral">{assessmentStatuses[item.status]}</Badge>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {cursor.success ? <Button variant="outline" asChild><Link href={history ? `${basePath}?history=1` : basePath}>First page</Link></Button> : null}
        {state.items.length > 25 && last ? <Button variant="outline" asChild><Link href={`${basePath}?${nextQuery}`}>Next page</Link></Button> : null}
      </div>
    </>
  );
}
