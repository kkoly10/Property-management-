import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOwnerApprovalLimit } from "@/lib/data/owner-approval-limit";
import { OwnerApprovalLimitForm } from "./owner-approval-limit-form";
import { OWNER_APPROVAL_LIMIT_COPY } from "./owner-approval-limit-copy";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Repair approvals" };

export default async function RepairApprovalSettingsPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const [read, query] = await Promise.all([getOwnerApprovalLimit(), searchParams]);
  const locale = authEntryLocale(query.lang);
  const copy = OWNER_APPROVAL_LIMIT_COPY[locale];
  return (
    <main lang={locale} className="min-h-screen gutter-5 py-5 lg:gutter-8 lg:py-10"><div className="mx-auto max-w-3xl space-y-6">
      <Button variant="ghost" asChild><Link href={locale === "es-MX" ? "/settings?lang=es-MX" : "/settings"}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.back}</Link></Button>
      <div><p className="text-sm font-semibold text-primary">{copy.settings}</p><h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">{copy.heading}</h1><p className="mt-2 text-muted-foreground">{copy.lead}</p></div>
      {read.mode === "error" ? <Alert variant="destructive"><AlertTitle>{copy.unavailable}</AlertTitle><AlertDescription>Support reference: {read.requestId}</AlertDescription></Alert> : null}
      {read.mode === "denied" ? <Alert variant="warning"><AlertTitle>{copy.denied}</AlertTitle></Alert> : null}
      {read.mode === "ready" || read.mode === "setup" ? (
        <Card>
          <CardHeader className="flex-row items-start gap-4 border-b">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground"><ShieldCheck aria-hidden="true" className="h-6 w-6" /></span>
            <div><CardTitle>{copy.cardTitle}</CardTitle><CardDescription>{copy.applies}</CardDescription></div>
          </CardHeader>
          <CardContent className="space-y-5 pt-6">
            <ul className="list-disc space-y-1.5 pl-5 text-sm">{copy.rules.map((rule) => <li key={rule}>{rule}</li>)}</ul>
            <OwnerApprovalLimitForm key={`${read.limit.version}`} limit={read.limit} locale={locale} disabled={read.mode !== "ready"} />
          </CardContent>
        </Card>
      ) : null}
    </div></main>
  );
}
