import Link from "next/link";
import { ArrowLeft, CircleAlert, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { PrivacyRequestCenter } from "@/app/settings/privacy/privacy-request-center";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/brand/wordmark";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { getPrivacyRequestWorkspace, type WorkspacePrivacyQueue } from "@/lib/data/privacy";
import { getActiveOrganizationId } from "@/lib/organization/context";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
const queueLabels = { all: "All cases", open: "Active cases", holds: "Legal and retention holds" } as const;

export const metadata: Metadata = { title: "Privacy requests" };

export default async function PrivacySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string; view?: string; before?: string; queue?: string }>;
}) {
  const query = await searchParams;
  const returnTo = safeRedirectPath(query.returnTo, "/");
  const organizationId = await getActiveOrganizationId();
  const personal = query.view === "personal" || !organizationId;
  const view = personal ? "personal" : "workspace";
  const before = z.uuid().safeParse(query.before).success ? query.before : undefined;
  const queue = query.queue === "open" || query.queue === "holds" ? query.queue : "all";
  const workspace = await getPrivacyRequestWorkspace(personal ? null : organizationId, before, queue);
  const viewHref = (target: "personal" | "workspace", filter: WorkspacePrivacyQueue = "all", cursor?: string) =>
    `/settings/privacy?${new URLSearchParams({ view: target, returnTo,
      ...(target === "workspace" && filter !== "all" ? { queue: filter } : {}), ...(cursor ? { before: cursor } : {}),
    })}`;
  const workspaceSummary = workspace.workspaceSummary;
  return (
    <div className="min-h-screen bg-[#f6f8fb]">
      <header className="border-b bg-white">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-5">
          <Wordmark />
          <Button variant="ghost" size="sm" asChild><Link href={returnTo}><ArrowLeft className="h-4 w-4" />Back</Link></Button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-6 p-5 sm:py-8">
        <div>
          <p className="text-sm font-semibold text-primary">Privacy rights center</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">{personal ? "Your information requests" : "Workspace information requests"}</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">Submit a request, verify your identity, or check its status.</p>
        </div>
        {organizationId ? (
          <nav aria-label="Privacy request history views" className="flex flex-wrap gap-2">
            <Button size="sm" variant={personal ? "default" : "outline"} asChild>
              <Link href={viewHref("personal")} aria-current={personal ? "page" : undefined}>My requests</Link>
            </Button>
            <Button size="sm" variant={personal ? "outline" : "default"} asChild>
              <Link href={viewHref("workspace")} aria-current={personal ? undefined : "page"}>Selected workspace</Link>
            </Button>
          </nav>
        ) : null}
        {workspace.mode === "setup" ? (
          <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Privacy workflow preview</AlertTitle><AlertDescription>This sample is read-only until Supabase is connected.</AlertDescription></Alert>
        ) : null}
        {workspace.mode === "error" ? (
          <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Privacy requests unavailable</AlertTitle><AlertDescription>Refresh and try again. Request {workspace.requestId}.</AlertDescription></Alert>
        ) : null}
        {workspace.workspaceFilterUnavailable ? (
          <Alert variant="info"><AlertTitle>Workspace case filters are unavailable</AlertTitle>
            <AlertDescription>The recent workspace requests appear below.</AlertDescription>
          </Alert>
        ) : null}
        {workspaceSummary ? (
          <nav aria-label="Workspace privacy case filters" className="flex flex-wrap gap-2">
            {(Object.keys(queueLabels) as WorkspacePrivacyQueue[]).map((filter) => (
              <Button key={filter} size="sm" variant={queue === filter ? "default" : "outline"} asChild>
                <Link href={viewHref("workspace", filter)} aria-current={queue === filter ? "page" : undefined}>
                  {queueLabels[filter]} ({workspaceSummary[filter].toLocaleString("en-US")})
                </Link>
              </Button>
            ))}
          </nav>
        ) : null}
        <PrivacyRequestCenter
          authenticatorLevel={workspace.authenticatorLevel}
          organizations={workspace.organizations}
          items={workspace.items}
          canRecordOutcomes={workspace.canRecordOutcomes}
          returnTo={viewHref(view, queue, before)}
          disabled={workspace.mode !== "ready"}
        />
        {before || workspace.nextCursor ? (
          <nav aria-label="Privacy request history pages" className="flex flex-wrap gap-2">
            {before ? <Button variant="outline" asChild><Link href={viewHref(view, queue)}>Latest requests</Link></Button> : null}
            {workspace.nextCursor ? <Button variant="outline" asChild><Link href={viewHref(view, queue, workspace.nextCursor)}>Older requests</Link></Button> : null}
          </nav>
        ) : null}
      </main>
    </div>
  );
}
