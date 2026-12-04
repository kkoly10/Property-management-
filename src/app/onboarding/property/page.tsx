import { AlertCircle, Building2 } from "lucide-react";
import { PropertyForm } from "@/app/onboarding/property/property-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getPropertySetupOptions } from "@/lib/data/portfolio";
import { getInventorySetupDraft, getSetupOrganization } from "@/lib/organization/setup";
import { Button } from "@/components/ui/button";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default async function PropertyOnboardingPage() {
  const context = await getSetupOrganization();
  const active = context.state === "active" ? context.active : null;
  const [setup, draft] = await Promise.all([
    getPropertySetupOptions(active?.organizationId ?? null),
    active ? getInventorySetupDraft(active.organizationId, "property") : null,
  ]);
  return (
    <Card>
      <CardHeader className="border-b"><span className="mb-2 flex h-10 w-10 items-center justify-center rounded-lg bg-secondary text-secondary-foreground"><Building2 className="h-5 w-5" /></span><CardTitle className="text-2xl">Add properties to your portfolio</CardTitle><CardDescription>Import a spreadsheet or add a property to one operating entity and one accounting book.</CardDescription></CardHeader>
      <CardContent className="space-y-6 pt-6">
        {setup.mode === "setup" ? <Alert variant="info" className="mb-6"><AlertCircle className="h-5 w-5" /><AlertTitle>Setup preview</AlertTitle><AlertDescription>Connect Supabase before submitting. The form is populated with a safe preview book.</AlertDescription></Alert> : null}
        {setup.books.length ? (
          <>
            {active?.customerPath !== "self_managing" ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/40 p-4">
                <p className="max-w-sm text-sm">Use the import center to validate your portfolio spreadsheet before committing any records.</p>
                <Button variant="outline" asChild><Link href="/app/imports/new">Import portfolio</Link></Button>
              </div>
            ) : null}
            <PropertyForm key={active?.organizationId} books={setup.books} organizationId={active?.organizationId} workspaceGeography={active ?? undefined}
              draft={draft ?? undefined} operationKey={draft?.operationKey ?? crypto.randomUUID()} />
          </>
        ) : (
          <Alert variant="warning">
            <AlertCircle className="h-5 w-5" />
            <AlertTitle>{setup.mode === "error" ? "Accounting books are unavailable" : "Create an accounting book first"}</AlertTitle>
            <AlertDescription>{setup.mode === "error" ? (
              <><Link href="/app" className="font-semibold underline">Open workspaces</Link> to check your selected workspace and access.</>
            ) : (
              <><Link href="/onboarding/entity" className="font-semibold underline">Set up an entity and book</Link> to add or import properties.</>
            )}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
