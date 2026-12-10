"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { authEntryPath, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { AUTH_SIGNUP_COPY } from "@/lib/auth/signup-copy";
import type { CustomerPath } from "@/lib/marketing/acquisition";
import { PRICING_ENTRY_COPY } from "@/lib/marketing/pricing-entry-copy";
import {
  CUSTOM_AGREEMENT_UNITS,
  ENTITLEMENTS,
  GROWTH_TRIAL_COPY,
  PLAN_LABELS,
  PLAN_ORDER,
  PRICE_BOOKS,
  annualSavingLabel,
  formatPrice,
  type BillingPeriod,
  type PlanCode,
  type PriceBook,
} from "@/lib/marketing/pricing";

const BOOKS: PriceBook[] = ["US", "CA", "MX"];

/** What each plan is for. Positioning only — every number comes from the price book. */
const PLAN_SUMMARY: Record<PlanCode, string> = {
  free: "One unit, to see the whole system with your own data before you commit.",
  starter: "A small portfolio run properly: rent, payments, maintenance and documents.",
  growth: "Multiple properties, a team, owners to report to, and a portfolio to migrate.",
  pro: "A larger book of business with metered units, deeper controls and implementation help.",
};

/**
 * The pricing explorer.
 *
 * Client-side only because of two controls — billing period and country price book. It reads
 * PRICE_BOOKS, which a test pins to file 11's own tables, so no price on this page can be edited here
 * without failing that test. That is deliberate: file 11 §7 exists because generated marketing images
 * showed prices that were never real, and someone who remembers those images must not be able to
 * "correct" this page toward them.
 */
export function PricingExplorer({ initialBook, initialPeriod, locale, customerPath }: {
  initialBook: PriceBook; initialPeriod: BillingPeriod; locale: AuthEntryLocale; customerPath: CustomerPath | null;
}) {
  const [period, setPeriod] = useState(initialPeriod);
  const [book, setBook] = useState(initialBook);
  const country = PRICE_BOOKS[book];
  const copy = PRICING_ENTRY_COPY[locale];
  const countryName = AUTH_SIGNUP_COPY[locale].priceBook;
  const commercialLanguage = locale === "es-MX" ? "en" : undefined;

  return (
    <div lang={locale}>
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div role="group" aria-label={copy.billingGroup} className="inline-flex max-w-full flex-wrap rounded-lg border bg-card p-1">
            {(["monthly", "annual"] as BillingPeriod[]).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setPeriod(value)}
                aria-pressed={period === value}
                className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
                  period === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {copy[value]}
              </button>
          ))}
        </div>

        <div role="group" aria-label={copy.countryGroup} className="inline-flex max-w-full flex-wrap rounded-lg border bg-card p-1">
            {BOOKS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setBook(value)}
                aria-pressed={book === value}
                className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
                  book === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {countryName(PRICE_BOOKS[value])}
              </button>
          ))}
        </div>
      </div>

      <p className="mt-4 text-sm text-muted-foreground">
        {copy.currencyNotice(country.currency, countryName(country))}{" "}
        <span lang={commercialLanguage}>Crecy uses localized price books rather than converting one currency at checkout.</span>
      </p>

      <div className="mt-8 grid overflow-hidden border-y bg-card sm:grid-cols-2 lg:grid-cols-4">
        {PLAN_ORDER.map((plan, index) => {
          const price = country.plans[plan];
          const minor = period === "monthly" ? price.monthlyMinor : price.annualMinor;
          const saving = period === "annual" ? annualSavingLabel(price) : null;
          const featured = plan === "growth";
          return (
            <div
              key={plan}
              className={`flex flex-col p-6 ${
                index === 1
                  ? "border-t sm:border-l sm:border-t-0"
                  : index === 2
                    ? "border-t lg:border-l lg:border-t-0"
                    : index === 3
                      ? "border-t sm:border-l lg:border-t-0"
                      : ""
              } ${featured ? "bg-[var(--brand-subtle)]" : ""}`}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-semibold" lang={commercialLanguage}>{PLAN_LABELS[plan]}</h3>
                {featured ? (
                  <span lang={commercialLanguage} className="border-b border-primary/40 pb-0.5 text-xs font-medium text-primary">Growth trial</span>
                ) : null}
              </div>

              <p className="mt-4">
                <span className="font-mono text-3xl font-semibold tabular-nums tracking-tight">{formatPrice(country, minor)}</span>
                <span className="ml-1.5 text-sm text-muted-foreground">{period === "monthly" ? copy.monthlyPrice : copy.annualPrice}</span>
              </p>
              <p className="mt-1 h-5 text-xs text-muted-foreground" lang={commercialLanguage}>{saving}</p>

              <p className="mt-3 text-sm font-medium" lang={commercialLanguage}>
                {price.includedUnits} active unit{price.includedUnits === 1 ? "" : "s"} included
              </p>
              <p className="mt-2 flex-1 text-sm leading-6 text-muted-foreground" lang={commercialLanguage}>{PLAN_SUMMARY[plan]}</p>

              <Button asChild className="mt-6 w-full" variant={featured ? "default" : "outline"}>
                <Link href={authEntryPath("/signup", locale, { signup: { path: customerPath, pricing: { plan, country: book, period } } })}>
                  {plan === "free" ? copy.startFree : <>{copy.startPlan}{" "}<span lang={commercialLanguage}>{PLAN_LABELS[plan]}</span></>}
                </Link>
              </Button>
            </div>
          );
        })}
      </div>

      <dl className="mt-8 grid border-t text-sm leading-6 sm:grid-cols-3 sm:divide-x" lang={commercialLanguage}>
        <div className="border-b py-4 sm:border-b-0 sm:pr-6">
          <dt className="font-medium">Above the Pro allowance</dt>
          <dd className="mt-1 text-muted-foreground">
            {formatPrice(country, country.overageMinor)} per additional active unit per month.
          </dd>
        </div>
        <div className="border-b py-4 sm:border-b-0 sm:px-6">
          <dt className="font-medium">{CUSTOM_AGREEMENT_UNITS}+ units</dt>
          <dd className="mt-1 text-muted-foreground">
            Request a custom agreement and guided setup.{" "}
            <Link href="/enterprise" className="font-semibold text-primary underline underline-offset-2">Request an assessment</Link>
          </dd>
        </div>
        <div className="border-b py-4 sm:border-b-0 sm:pl-6">
          <dt className="font-medium">Trial</dt>
          <dd className="mt-1 text-muted-foreground">{GROWTH_TRIAL_COPY}.</dd>
        </div>
      </dl>

      <h2 id="compare" className="mt-20 text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">
        {copy.compare}
      </h2>
      <p className="mt-3 max-w-2xl text-muted-foreground" lang={commercialLanguage}>
        Entitlements are enforced on the server. Hiding a button is not the same as withholding a
        capability, so a plan limit is a limit wherever the request comes from.
      </p>

      <p className="mt-6 text-sm text-muted-foreground sm:hidden" aria-hidden="true">
        {copy.compareScroll}
      </p>
      {/* A scrollable region must be reachable by keyboard (WCAG 2.1.1). Without tabIndex a keyboard-only
          visitor cannot scroll this table at all, and on a phone it is the only way to see the Growth and
          Pro columns — so the plan comparison would be unreadable for them on the page that decides
          whether someone buys. role + label make it announce itself rather than being an unnamed stop. */}
      <div
        role="region"
        aria-label={copy.compareRegion}
        tabIndex={0}
        className="mt-4 min-w-0 max-w-full overflow-x-auto border-y focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:mt-8"
      >
        <table className="w-full min-w-[44rem] border-collapse text-sm">
          <caption className="sr-only">{copy.compareCaption}</caption>
          <thead>
            <tr className="bg-muted/50 text-left">
              <th scope="col" className="px-4 py-3 font-semibold">{copy.capability}</th>
              {PLAN_ORDER.map((plan) => (
                <th key={plan} scope="col" className="px-4 py-3 font-semibold" lang={commercialLanguage}>{PLAN_LABELS[plan]}</th>
              ))}
            </tr>
          </thead>
          <tbody lang={commercialLanguage}>
            {ENTITLEMENTS.map((row) => (
              <tr key={row.capability} className="border-t">
                <th scope="row" className="px-4 py-3 text-left font-medium">{row.capability}</th>
                {PLAN_ORDER.map((plan) => (
                  <td key={plan} className="px-4 py-3 text-muted-foreground">{row.values[plan]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
