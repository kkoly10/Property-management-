import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, CircleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Wordmark } from "@/components/brand/wordmark";
import { getSignableDelivery } from "@/lib/data/signatures";
import { SignCeremony } from "./sign-ceremony";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Sign document", "Firmar documento");

export const dynamic = "force-dynamic";

/**
 * Signing is one route for residents and owners. Owners arrive from the owner document register with
 * `from=owner`, and every way out of signing (Back, the certificate, the certificate's Back) keeps
 * them in the owner portal instead of dropping them into the resident one.
 */
export default async function SignDocumentPage({ params, searchParams }: {
  params: Promise<{ deliveryId: string }>;
  searchParams?: Promise<{ from?: string | string[] }>;
}) {
  const [{ deliveryId }, query] = await Promise.all([params, searchParams ?? Promise.resolve({ from: undefined })]);
  const owner = query.from === "owner";
  const backHref = owner ? "/owner/documents" : "/documents";
  const certificateHref = `/documents/${deliveryId}/certificate${owner ? "?from=owner" : ""}`;
  const state = await getSignableDelivery(deliveryId);

  if (state.mode === "missing") {
    return <Shell backHref={backHref}><Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Document not found</AlertTitle><AlertDescription>This signing link is no longer valid. Return to your documents.</AlertDescription></Alert></Shell>;
  }
  if (state.mode === "error" || !state.delivery) {
    return <Shell backHref={backHref}><Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Signing unavailable</AlertTitle><AlertDescription>Refresh and try again.{state.requestId ? ` Request ${state.requestId}.` : ""}</AlertDescription></Alert></Shell>;
  }

  const delivery = state.delivery;
  // Already signed: nothing to do here — send the signer to their certificate.
  if (delivery.alreadySignedId) redirect(certificateHref);

  return <Shell backHref={backHref}>
    {state.mode === "setup" ? <Alert variant="info"><CircleAlert className="h-5 w-5" /><AlertTitle>Signing preview</AlertTitle><AlertDescription>This is a preview of the signing experience until the workspace is connected.</AlertDescription></Alert> : null}
    <div>
      <p className="text-sm text-muted-foreground">Electronic signature</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Sign {delivery.title}</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Review the electronic signing disclosure and the delivered document before signing.</p>
    </div>
    {!delivery.signable && state.mode === "ready" ? <Alert variant="warning"><CircleAlert className="h-5 w-5" /><AlertTitle>Not ready to sign</AlertTitle><AlertDescription>This document has not finished security scanning, or is not available to you to sign.</AlertDescription></Alert> : null}
    <Card><CardContent className="p-4 sm:p-6">
      <SignCeremony
        deliveryId={delivery.deliveryId}
        organizationId={delivery.organizationId}
        documentTitle={delivery.title}
        versionId={delivery.versionId}
        sha256Hex={delivery.sha256Hex}
        versionNumber={delivery.versionNumber}
        esignConsent={delivery.esignConsent}
        disabled={state.mode !== "ready" || !delivery.signable}
        certificateHref={certificateHref}
      />
    </CardContent></Card>
  </Shell>;
}

function Shell({ children, backHref }: { children: React.ReactNode; backHref: string }) {
  return <div className="min-h-screen bg-[#f6f8fb] pb-24">
    <header className="border-b bg-white"><div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-5"><Wordmark /><Badge variant="info">Secure signing</Badge></div></header>
    <main className="mx-auto max-w-3xl space-y-5 p-5 sm:py-8">
      <Button asChild variant="ghost" size="sm"><Link href={backHref}><ArrowLeft className="h-4 w-4" />Documents</Link></Button>
      {children}
    </main>
  </div>;
}
