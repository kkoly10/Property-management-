import { EntityBookForm } from "@/app/onboarding/entity/entity-book-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getSetupOrganization, getWorkspaceBookDraft, getWorkspaceSetup } from "@/lib/organization/setup";
import { Button } from "@/components/ui/button";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default async function EntityOnboardingPage() {
  const context = await getSetupOrganization();
  const active = context.state === "active" ? context.active : null;
  const setup = active ? await getWorkspaceSetup(active.organizationId, active.customerPath === "self_managing") : null;
  const draft = active && active.customerPath !== "self_managing" && !setup?.hasBook
    ? await getWorkspaceBookDraft(active.organizationId) : null;
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle className="text-2xl">Operating entity and accounting book</CardTitle>
        <CardDescription>Each accounting book belongs to a legal operating entity and uses one functional currency.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 pt-6">
        {active?.customerPath === "self_managing" ? (
          <Button asChild><Link href="/app/rentals/new">Set up your rental</Link></Button>
        ) : setup?.hasBook ? (
          <>
            <p className="text-sm text-muted-foreground">This workspace has an open accounting book. Continue with a spreadsheet import or add a property manually.</p>
            <Button asChild><Link href="/onboarding/property">Continue portfolio setup</Link></Button>
          </>
        ) : draft || context.state === "setup" ? (
          <EntityBookForm key={active?.organizationId} organizationId={active?.organizationId}
            country={active?.headquartersCountryCode} draft={draft ?? undefined} idempotencyKey={crypto.randomUUID()} />
        ) : active ? (
          <p role="alert" className="text-sm">We could not open this setup draft. Refresh or ask a workspace administrator to continue.</p>
        ) : (
          <p className="text-sm">Select or create a workspace before setting up an entity. <Link href="/app" className="font-semibold text-primary underline">Open workspaces</Link></p>
        )}
      </CardContent>
    </Card>
  );
}
