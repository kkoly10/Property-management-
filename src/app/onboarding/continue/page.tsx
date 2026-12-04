import Link from "next/link";
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { customerPathFrom, signupIntentIdFrom } from "@/lib/marketing/acquisition";
import { PLAN_LABELS, PRICE_BOOKS } from "@/lib/marketing/pricing";
import { getSetupOrganization, getSignupPricingIntent } from "@/lib/organization/setup";

export const dynamic = "force-dynamic";

export default async function ContinueSignupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, context] = await Promise.all([searchParams, getSetupOrganization()]);
  const intentId = signupIntentIdFrom(params.intent);
  const intent = intentId ? await getSignupPricingIntent(intentId) : null;
  const path = intent?.customerPath ?? customerPathFrom(params.path) ?? "property_manager";
  const selfManaging = path === "self_managing";
  const createParams = new URLSearchParams({ path });
  if (intent) createParams.set("intent", intent.id);
  const createPath = `/onboarding/organization?${createParams}`;

  if (intent && context.state === "none") redirect(createPath);
  if (intent?.organizationId) redirect(selfManaging ? "/onboarding/landlord" : "/app");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Continue workspace setup</CardTitle>
        <CardDescription>
          {intent
            ? `Plan preference ${PLAN_LABELS[intent.pricing.plan]} · ${PRICE_BOOKS[intent.pricing.country].label} · ${intent.pricing.period}. New workspaces begin with the Growth trial.`
            : "This link could not recover a pricing preference. You can review pricing again or continue to your workspaces."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-3">
        {context.state === "active" || context.state === "unselected" || context.state === "revoked" ? (
          <>
            <Button asChild><Link href={selfManaging ? "/onboarding/landlord" : "/app"}>Open workspaces</Link></Button>
            {intent ? <Button variant="outline" asChild><Link href={createPath}>Create a separate workspace</Link></Button> : null}
          </>
        ) : context.state === "none" ? (
          <Button asChild><Link href={createPath}>Create a workspace</Link></Button>
        ) : null}
        {!intent ? <Button variant="outline" asChild><Link href="/pricing">Review pricing</Link></Button> : null}
      </CardContent>
    </Card>
  );
}
