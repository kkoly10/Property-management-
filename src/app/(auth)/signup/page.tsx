import Link from "next/link";
import { SignupCheckEmail, SignupForm } from "@/app/(auth)/signup/signup-form";
import { Wordmark } from "@/components/brand/wordmark";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { customerPathFrom, pricingIntentFrom, signupIntentIdFrom, signupPath, signupResumePath } from "@/lib/marketing/acquisition";
import { formatPrice, PLAN_LABELS, PRICE_BOOKS } from "@/lib/marketing/pricing";

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const customerPath = customerPathFrom(params.path);
  const pricing = pricingIntentFrom(params.plan, params.country, params.period);
  const selfManaging = customerPath === "self_managing";
  const checkEmail = params.check_email === "1";
  const book = pricing ? PRICE_BOOKS[pricing.country] : null;
  const price = book && pricing ? book.plans[pricing.plan] : null;
  const intent = checkEmail ? signupIntentIdFrom(params.intent) : null;
  const next = intent && customerPath ? signupResumePath(intent, customerPath) : selfManaging ? "/onboarding/landlord" : "/app";
  const signIn = next === "/app" ? "/login" : `/login?next=${encodeURIComponent(next)}`;

  return (
    <div className="w-full max-w-md">
      <div className="mb-8 lg:hidden"><Wordmark /></div>
      <Card className="border-0 shadow-none sm:border sm:shadow-[0_12px_32px_rgba(16,24,40,0.08)]">
        <CardHeader className="pb-4">
          <CardTitle className="text-2xl">{checkEmail ? "Check your email" : selfManaging ? "Create your landlord account" : "Create your Crecy account"}</CardTitle>
          {!checkEmail ? (
            <CardDescription>
              {selfManaging ? "Start with the home or space you rent." : "Start with the rentals you operate."} New workspaces
              start with a 30-day Growth trial. No card is required.
            </CardDescription>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-5">
          {book && price && pricing ? (
            <div className="rounded-md border bg-muted/40 p-4 text-sm">
              <p className="font-semibold">{PLAN_LABELS[pricing.plan]} · {book.label}</p>
              <p className="mt-1 text-muted-foreground">
                {formatPrice(book, pricing.period === "annual" ? price.annualMinor : price.monthlyMinor)} {book.currency}
                {pricing.period === "annual" ? " / year" : " / month"}
                {" · Your plan preference after the trial"}
              </p>
              <Link href="/pricing" className="mt-2 inline-block font-semibold text-primary underline underline-offset-4">Change plan</Link>
            </div>
          ) : null}
          {params.auth_error ? <Alert variant="destructive"><AlertTitle>That link could not be verified</AlertTitle><AlertDescription>Request a new sign-in link and try again.</AlertDescription></Alert> : null}
          {checkEmail ? (
            <>
              <SignupCheckEmail next={next} />
              <div className="flex flex-wrap gap-4 text-sm font-semibold text-primary">
                <Link href={signupPath(customerPath, pricing)} className="underline underline-offset-4">Use a different email</Link>
                <Link href={signIn} className="underline underline-offset-4">Sign in</Link>
              </div>
            </>
          ) : (
            <>
              <SignupForm initialCustomerPath={customerPath} pricing={pricing} />
              {customerPath ? <Link href={signupPath(null, pricing)} className="text-sm font-semibold text-primary underline underline-offset-4">Change workspace type</Link> : null}
            </>
          )}
        </CardContent>
      </Card>
      <p className="mt-6 text-center text-xs leading-5 text-muted-foreground">
        Review the <Link href="/legal/operator-terms" className="underline underline-offset-2">Operator Terms</Link> and{" "}
        <Link href="/legal/privacy-notice" className="underline underline-offset-2">Privacy Notice</Link> before creating a workspace.
      </p>
    </div>
  );
}
