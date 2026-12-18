import Image from "next/image";
import { headers } from "next/headers";
import { LoginForm } from "@/app/(auth)/login/login-form";
import { AuthLanguageLink } from "@/components/auth/auth-language-link";
import { Wordmark } from "@/components/brand/wordmark";
import { LivingCommunityIdentity } from "@/components/crecy/living-community-identity";
import { classifyHost } from "@/lib/runtime/host";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryLocale, isDirectSignupRetryPath, onboardingEntryPath, professionalSignupSignInPath } from "@/lib/auth/entry-locale";
import { authSignInCopy, authSurfaceFor } from "@/lib/auth/surface-copy";
import { getPublicLivingCommunityPresentation } from "@/lib/data/living-community";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { signupResumeFrom } from "@/lib/marketing/acquisition";
import { localizedTitle } from "@/components/auth/page-title";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Sign in", "es-MX": "Iniciar sesión" }, searchParams);
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{
  next?: string | string[]; auth_error?: string; password_reset?: string; session_notice?: string; signup_retry?: string | string[]; lang?: string;
}> }) {
  const params = await searchParams;
  const next = typeof params.next === "string" ? params.next : undefined;
  const locale = authEntryLocale(params.lang);
  const text = AUTH_ENTRY_COPY[locale];
  const requestHeaders = await headers();
  const classification = classifyHost(requestHeaders.get("host"));
  const surface = authSurfaceFor(classification);
  const copy = authSignInCopy(surface, locale);
  const directSignupRetry = params.signup_retry === "1" && isDirectSignupRetryPath(next)
    && (classification.kind === "app" || classification.kind === "development");
  const resumeSignup = params.auth_error === "1" && Boolean(next && (directSignupRetry || signupResumeFrom(next)
    || onboardingEntryPath(next, "en-US") === professionalSignupSignInPath));
  const community = classification.kind === "living-community"
    ? await getPublicLivingCommunityPresentation(classification.community)
    : null;

  return (
    <div lang={locale} className="w-full max-w-[430px]">
      <div className="mb-6 lg:hidden">
        <Wordmark product={copy.product} className="max-w-[9rem]" />
      </div>

      {community ? (
        <LivingCommunityIdentity
          className="mb-7 min-h-[220px] rounded-[1rem] shadow-[0_18px_45px_rgba(6,95,63,.18)] lg:hidden"
          title={community.displayName}
          subtitle={community.publicAddressText ?? text.residentPortal}
          media={community.heroImageUrl ? (
            <Image
              src={community.heroImageUrl}
              alt=""
              fill
              unoptimized
              priority
              sizes="100vw"
              className="object-cover"
            />
          ) : undefined}
          badge={
            <span className="rounded-full border border-white/20 bg-black/20 px-2.5 py-1 text-[10px] font-semibold text-white backdrop-blur-sm">
              {community.isDemo ? "Crecy Living · Demo" : "Crecy Living"}
            </span>
          }
        />
      ) : null}

      <div className="border-b pb-6">
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <p className="text-sm font-medium text-primary">{community ? text.welcomeHome : text.welcome}</p>
          <AuthLanguageLink route="/login" locale={locale} options={{ ...params, next, signup_retry: directSignupRetry ? "1" : undefined }} />
        </div>
        <h2 className="mt-2 text-[2rem] font-semibold leading-[1.1] tracking-[-0.04em] text-foreground">
          {community ? text.communitySignIn(community.displayName) : copy.title}
        </h2>
        <p className="mt-3 max-w-sm text-sm leading-6 text-muted-foreground">
          {community
            ? text.communityDescription
            : copy.description}
        </p>
      </div>

      <div className="space-y-5 pt-7">
        {params.auth_error === "1" ? (
          <Alert variant="destructive"><AlertTitle>{text.invalidLinkTitle}</AlertTitle><AlertDescription>{text.invalidLinkDescription}</AlertDescription></Alert>
        ) : null}
        {params.password_reset === "1" ? (
          <Alert variant={params.session_notice === "1" ? "info" : "success"}>
            <AlertTitle>{text.passwordUpdated}</AlertTitle>
            <AlertDescription>
              {text.useNewPassword}
              {params.session_notice === "1" ? ` ${text.sessionsNotConfirmed}` : ""}
            </AlertDescription>
          </Alert>
        ) : null}
        <LoginForm locale={locale} next={next} emailLabel={copy.emailLabel} showTrialLink={copy.showTrialLink} resumeSignup={resumeSignup} />
      </div>

      <p className="mt-8 border-t pt-5 text-xs leading-5 text-muted-foreground lg:hidden">
        {copy.footnote}
      </p>
    </div>
  );
}
