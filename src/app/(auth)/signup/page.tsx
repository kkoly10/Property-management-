import Link from "next/link";
import { SignupCheckEmail, SignupForm } from "@/app/(auth)/signup/signup-form";
import { AuthLanguageLink } from "@/components/auth/auth-language-link";
import { Wordmark } from "@/components/brand/wordmark";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryLocale, authEntryPath, pricingReviewPath, signupSignInNext } from "@/lib/auth/entry-locale";
import { AUTH_SIGNUP_COPY } from "@/lib/auth/signup-copy";
import { customerPathFrom, pricingIntentFrom, signupIntentIdFrom } from "@/lib/marketing/acquisition";
import { formatPrice, PLAN_LABELS, PRICE_BOOKS } from "@/lib/marketing/pricing";
import { localizedTitle } from "@/components/auth/page-title";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Create your account", "es-MX": "Crea tu cuenta" }, searchParams);
}

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = authEntryLocale(params.lang);
  const entry = AUTH_ENTRY_COPY[locale];
  const copy = AUTH_SIGNUP_COPY[locale];
  const customerPath = customerPathFrom(params.path);
  const pricing = pricingIntentFrom(params.plan, params.country, params.period);
  const selfManaging = customerPath === "self_managing";
  const checkEmail = params.check_email === "1";
  const authError = params.auth_error === "1";
  const book = pricing ? PRICE_BOOKS[pricing.country] : null;
  const price = book && pricing ? book.plans[pricing.plan] : null;
  const intent = checkEmail && pricing && customerPath ? signupIntentIdFrom(params.intent) : null;
  const next = signupSignInNext(customerPath, pricing, intent);
  const signIn = authEntryPath("/login", locale, { next });
  const signup = { path: customerPath, pricing, checkEmail, intent };
  const legalLanguage = locale === "es-MX" ? "en" : undefined;

  return (
    <div lang={locale} className="w-full max-w-md">
      <div className="mb-8 lg:hidden"><Wordmark /></div>
      <Card className="border-0 shadow-none sm:border sm:shadow-[0_12px_32px_rgba(16,24,40,0.08)]">
        <CardHeader className="pb-4">
          <CardTitle className="text-2xl">{checkEmail ? entry.checkEmail : selfManaging ? copy.landlordHeading : copy.signupHeading}</CardTitle>
          {!checkEmail ? (
            <CardDescription>{selfManaging ? copy.landlordLead : copy.operatorLead} {copy.trial}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-5">
          {book && price && pricing ? (
            <div className="rounded-md border bg-muted/40 p-4 text-sm">
              <p className="font-semibold">{PLAN_LABELS[pricing.plan]} · {copy.priceBook(book)}</p>
              <p className="mt-1 text-muted-foreground">
                {formatPrice(book, pricing.period === "annual" ? price.annualMinor : price.monthlyMinor)} {book.currency}
                {pricing.period === "annual" ? copy.annually : copy.monthly}
                {" · "}{copy.planPreference}
              </p>
              <Link href={pricingReviewPath(locale, customerPath, pricing)} className="mt-2 inline-block font-semibold text-primary underline underline-offset-4">{copy.changePlan}</Link>
            </div>
          ) : null}
          {authError ? <Alert variant="destructive"><AlertTitle>{entry.invalidLinkTitle}</AlertTitle><AlertDescription>{copy.invalidLinkDescription}</AlertDescription></Alert> : null}
          {checkEmail ? (
            <>
              <SignupCheckEmail key={next} locale={locale} next={next ?? "/app"} />
              <div className="flex flex-wrap gap-4 text-sm font-semibold text-primary">
                <Link href={authEntryPath("/signup", locale, { signup: { path: customerPath, pricing } })} className="underline underline-offset-4">{copy.useDifferentEmail}</Link>
                <Link href={signIn} className="underline underline-offset-4">{entry.signIn}</Link>
              </div>
            </>
          ) : (
            <>
              <SignupForm locale={locale} initialCustomerPath={customerPath} pricing={pricing} />
              {customerPath ? <Link href={authEntryPath("/signup", locale, { signup: { path: null, pricing } })}
                className="text-sm font-semibold text-primary underline underline-offset-4">{copy.changeWorkspace}</Link> : null}
            </>
          )}
        </CardContent>
      </Card>
      <div className="mt-3 text-center">
        <AuthLanguageLink route="/signup" locale={locale} options={{ signup, auth_error: authError ? "1" : undefined }} />
      </div>
      <p className="mt-2 text-center text-xs leading-5 text-muted-foreground">
        {copy.legalIntro}{" "}
        <Link href="/legal/operator-terms" hrefLang={legalLanguage} target="_blank" rel="noopener noreferrer"
          prefetch={false} aria-describedby="signup-legal-review" className="underline underline-offset-2">{copy.operatorTerms}</Link>{" "}
        {copy.legalConjunction}{" "}
        <Link href="/legal/privacy-notice" hrefLang={legalLanguage} target="_blank" rel="noopener noreferrer"
          prefetch={false} aria-describedby="signup-legal-review" className="underline underline-offset-2">{copy.privacyNotice}</Link>{" "}
        {copy.legalPurpose}{" "}<span id="signup-legal-review">{copy.legalReviewNewTab}</span>
      </p>
    </div>
  );
}
