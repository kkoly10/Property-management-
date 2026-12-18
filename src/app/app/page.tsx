import { redirect } from "next/navigation";
import { RentalOverview } from "@/components/app/rental-overview";
import { WorkspaceSetupNotice } from "@/components/app/workspace-setup-notice";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import Link from "next/link";
import {
  ArrowRight,
  Building2,
  CircleAlert,
  CircleCheckBig,
  CreditCard,
  Filter,
  Landmark,
  Settings2,
  UsersRound,
} from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { MetricStrip, type MetricStripItem } from "@/components/crecy/metric-strip";
import { OperatorAttentionRail } from "@/components/crecy/operator-attention-rail";
import { PageHeader } from "@/components/crecy/page-header";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { parseDashboardFilters, type DashboardFilters } from "@/lib/dashboard-filters";
import { getDashboardState, type DashboardState } from "@/lib/data/dashboard";
import { getFirstPortfolioImportResume } from "@/lib/data/imports";
import { getFirstPropertyOwnershipSetup } from "@/lib/data/ownership-setup";
import { getProfessionalPaymentSetup } from "@/lib/data/payment-setup";
import { getFirstTeamSetup } from "@/lib/data/staff";
import { getActiveOrganizationId, getOrganizationContext } from "@/lib/organization/context";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";
import { ownershipSetupHref } from "@/lib/organization/ownership-setup";
import { paymentSetupHref } from "@/lib/organization/payment-setup";
import { DASHBOARD_COPY, type DashboardCopy } from "./dashboard-copy";
import { getWorkspaceSetup } from "@/lib/organization/setup";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

type DashboardPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const money = (amountMinor: number, currencyCode: string, locale: AuthEntryLocale) => new Intl.NumberFormat(locale, {
  style: "currency",
  currency: currencyCode,
  maximumFractionDigits: 0,
}).format(amountMinor / 100);

const day = (value: string, locale: AuthEntryLocale) => new Intl.DateTimeFormat(locale, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
}).format(new Date(`${value}T12:00:00.000Z`));

/**
 * A moment in time, shown in the workspace's own time zone (falling back to UTC when the workspace
 * has none or it is not a zone this runtime knows). Operators read "11:53 PM UTC" as a typo.
 */
const timestamp = (value: string, locale: AuthEntryLocale, timeZone = "UTC") => {
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(new Date(value));
  }
};

/**
 * Overdue balances carry the oldest unpaid due DATE, which the database widens to midnight. Showing
 * it as a time ("Nov 1, 12:00 AM UTC") invents a time nobody chose, so these show the date alone.
 * The date part of the ISO string is the original calendar date in any session time zone.
 */
const attentionWhen = (item: DashboardState["attention"][number], locale: AuthEntryLocale, timeZone: string) =>
  item.kind === "overdue_balance" && /^\d{4}-\d{2}-\d{2}/.test(item.occurredAt)
    ? day(item.occurredAt.slice(0, 10), locale)
    : timestamp(item.occurredAt, locale, timeZone);

const titleCase = (value: string) => value
  .replaceAll(".", " ")
  .replaceAll("_", " ")
  .replace(/\b\w/g, (character) => character.toUpperCase());

function recordedTenancyDates(totalUnits: number | null, unitsWithinDates: number | null, copy: DashboardCopy) {
  if (totalUnits === null || unitsWithinDates === null) return { value: copy.restricted, detail: null };
  if (totalUnits === 0) return { value: copy.noUnits, detail: null };
  return {
    value: `${Math.round((unitsWithinDates / totalUnits) * 100)}%`,
    detail: copy.recordedUnits(unitsWithinDates, totalUnits),
  };
}

function workspaceSetupRetryHref(filters: DashboardFilters, locale: AuthEntryLocale) {
  const params = new URLSearchParams({ from: filters.fromDate, to: filters.toDate });
  if (locale === "es-MX") params.set("lang", locale);
  if (filters.propertyId) params.set("propertyId", filters.propertyId);
  if (filters.accountingBookId) params.set("bookId", filters.accountingBookId);
  return `/app?${params.toString()}`;
}

function paymentSetupBook(dashboard: DashboardState) {
  const { accountingBookId, propertyId, propertyCount } = dashboard.scope;
  const { properties, books } = dashboard.filters;
  if (propertyId) {
    const book = properties.find((property) => property.propertyId === propertyId)?.accountingBookId;
    return book && (!accountingBookId || accountingBookId === book) ? book : null;
  }
  if (accountingBookId) return books.some((book) => book.accountingBookId === accountingBookId) ? accountingBookId : null;
  if (propertyCount === 0 || properties.length !== propertyCount) return null;
  const portfolioBooks = new Set(properties.map((property) => property.accountingBookId));
  return portfolioBooks.size === 1 ? properties[0].accountingBookId : null;
}

export const metadata: Metadata = { title: "Dashboard" };

export default async function DashboardPage({ searchParams }: DashboardPageProps) {
  const [context, params] = await Promise.all([getOrganizationContext(), searchParams]);
  const locale = authEntryLocale(params.lang);
  // A technician's home is their own jobs; the dashboard is built from sections they cannot open.
  if (context.state === "active" && context.active.roleCode === "maintenance_technician") redirect("/app/maintenance");
  if (context.state === "active" && context.active.customerPath === "self_managing") {
    return <RentalOverview workspace={await getRentalWorkspace()} locale={locale} />;
  }
  const copy = DASHBOARD_COPY[locale];
  const parsed = parseDashboardFilters(params);
  const organizationId = await getActiveOrganizationId();
  const [dashboard, setup] = await Promise.all([
    getDashboardState(organizationId, parsed.filters),
    context.state === "active" && ["org_owner", "org_admin"].includes(context.active.roleCode)
      ? getWorkspaceSetup(context.active.organizationId, false)
      : null,
  ]);
  const importResume = context.active?.customerPath === "property_manager" && setup?.mode === "ready" && setup.hasBook && !setup.hasInventory
    ? await getFirstPortfolioImportResume(context.active.organizationId) : undefined;
  const scopedProperty = dashboard.scope.propertyId;
  const scopedBook = dashboard.scope.accountingBookId;
  const setupScopeMatches = (params.propertyId === undefined || (typeof params.propertyId === "string"
    && Boolean(scopedProperty && parsed.filters.propertyId?.toLowerCase() === scopedProperty.toLowerCase())))
    && (params.bookId === undefined || (typeof params.bookId === "string"
      && Boolean(scopedBook && parsed.filters.accountingBookId?.toLowerCase() === scopedBook.toLowerCase())));
  const canUseOwnershipScope = setupScopeMatches && (Boolean(scopedProperty) || !scopedBook);
  const paymentBookId = setupScopeMatches ? paymentSetupBook(dashboard) : null;
  const [teamSetup, ownershipSetup, paymentSetup] = organizationId && context.active?.organizationId === organizationId
    && context.active.customerPath === "property_manager" && dashboard.mode === "ready"
    && dashboard.scope.organizationId === organizationId && setup?.mode === "ready" && setup.hasBook && setup.hasInventory
    ? await Promise.all([
      getFirstTeamSetup(organizationId),
      canUseOwnershipScope ? getFirstPropertyOwnershipSetup(organizationId, scopedProperty) : null,
      paymentBookId ? getProfessionalPaymentSetup(organizationId, paymentBookId) : null,
    ]) : ["none", null, null] as const;
  const teamSettingsParams = new URLSearchParams({ workspace: organizationId ?? "", ...(locale === "es-MX" ? { lang: locale } : {}) });
  const filters = {
    ...parsed.filters,
    propertyId: dashboard.scope.propertyId ?? parsed.filters.propertyId,
    accountingBookId: dashboard.scope.accountingBookId ?? parsed.filters.accountingBookId,
  };
  const timeZone = context.state === "active" ? context.active.defaultTimeZone ?? "UTC" : "UTC";
  const cutoff = dashboard.scope.cutoffAt ? timestamp(dashboard.scope.cutoffAt, locale, timeZone) : copy.disconnected;
  const { portfolio, maintenance } = dashboard.domains;
  const wholePortfolio = !filters.propertyId && !filters.accountingBookId;
  const tenancyDates = recordedTenancyDates(portfolio ? dashboard.metrics.totalUnits : null,
    portfolio ? dashboard.metrics.occupiedUnits : null, copy);

  const metrics: MetricStripItem[] = [
    {
      label: copy.tenancyDates,
      value: tenancyDates.value,
      detail: portfolio ? tenancyDates.detail : copy.portfolioAccess,
      href: portfolio && wholePortfolio ? "/app/properties" : undefined,
    },
    {
      label: copy.workOrders,
      value: maintenance ? dashboard.metrics.openWorkOrders : copy.restricted,
      detail: maintenance ? copy.activeWork : copy.maintenanceAccess,
      href: maintenance && wholePortfolio ? "/app/maintenance" : undefined,
      emphasis: dashboard.metrics.openWorkOrders > 0 ? "warning" : "default",
    },
    {
      label: copy.expiringLeases,
      value: dashboard.domains.portfolio ? dashboard.metrics.expiringLeases : copy.restricted,
      detail: copy.expirationWindow,
    },
    {
      label: copy.ownerApprovals,
      value: dashboard.domains.owners ? dashboard.metrics.pendingOwnerApprovals : copy.restricted,
      detail: dashboard.domains.owners ? <>
        {copy.pendingApprovals}
        {dashboard.domains.ownerApprovalQueue ? <Link href="/app/owner-approvals?view=open"
          className="mt-1 flex min-h-11 w-fit items-center font-semibold text-primary underline underline-offset-4 sm:min-h-7">{copy.approvalQueue}</Link> : null}
      </> : copy.approvalAccess,
      emphasis: dashboard.metrics.pendingOwnerApprovals > 0 ? "brand" : "default",
    },
  ];

  return (
    <div lang={locale} className="mx-auto max-w-[1480px] space-y-7">
      <PageHeader
        context={dashboard.organizationName}
        title={copy.title}
        description={copy.description}
        meta={
          <span>
            {copy.cutoff} <span className="font-medium text-foreground">{cutoff}</span>
            <span aria-hidden="true"> · </span>
            {copy.period} {day(filters.fromDate, locale)} – {day(filters.toDate, locale)}
          </span>
        }
      />

      {setup?.mode === "unavailable" ? (
        <Alert variant="warning">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.setupProgressUnavailable}</AlertTitle>
          <AlertDescription>
            {/* A full navigation retries the read even when the filtered URL stays the same. */}
            <a href={workspaceSetupRetryHref(filters, locale)} className="font-semibold underline underline-offset-4">
              {copy.retrySetupProgress}
            </a>
          </AlertDescription>
        </Alert>
      ) : setup?.mode === "ready" && !setup.hasInventory ? (
        <WorkspaceSetupNotice hasBook={setup.hasBook} pricing={setup.pricing} locale={locale} importResume={importResume} />
      ) : null}

      {teamSetup === "available" ? (
        <Alert variant="info">
          <UsersRound aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.teamSetup}</AlertTitle>
          <AlertDescription>
            <p>{copy.teamSetupHelp}</p>
            <a href={`/settings/team?${teamSettingsParams}`} hrefLang="en" className="font-semibold underline underline-offset-4">
              {copy.teamSetupLink}
            </a>
          </AlertDescription>
        </Alert>
      ) : teamSetup === "unavailable" ? (
        <Alert variant="warning">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.teamSetupUnavailable}</AlertTitle>
          <AlertDescription>
            <a href={workspaceSetupRetryHref(filters, locale)} className="font-semibold underline underline-offset-4">
              {copy.retryTeamSetup}
            </a>
          </AlertDescription>
        </Alert>
      ) : null}

      {ownershipSetup?.mode === "ready" ? (
        <Alert variant="info">
          <Landmark aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.ownershipSetup}</AlertTitle>
          <AlertDescription>
            <p>{copy.ownershipSetupHelp(ownershipSetup.target.propertyName)}</p>
            <a href={ownershipSetupHref("/app/owners", ownershipSetup.target, locale)} hrefLang="en"
              className="font-semibold underline underline-offset-4">{copy.ownershipSetupLink}</a>
          </AlertDescription>
        </Alert>
      ) : ownershipSetup?.mode === "unavailable" ? (
        <Alert variant="warning">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.ownershipSetupUnavailable}</AlertTitle>
          <AlertDescription>
            <a href={workspaceSetupRetryHref(filters, locale)} className="font-semibold underline underline-offset-4">
              {copy.retryOwnershipSetup}
            </a>
          </AlertDescription>
        </Alert>
      ) : null}

      {paymentSetup?.mode === "ready" ? (
        <Alert variant="info">
          <CreditCard aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.paymentSetup}</AlertTitle>
          <AlertDescription>
            <p>{copy.paymentSetupStatus(paymentSetup.target.entityDisplayName, paymentSetup.target.status)}</p>
            {!paymentSetup.target.stripeConfigured ? <p>{copy.paymentSetupConfiguration}</p> : null}
            <a href={paymentSetupHref(paymentSetup.target, locale)} className="font-semibold underline underline-offset-4">
              {copy.paymentSetupLink}
            </a>
          </AlertDescription>
        </Alert>
      ) : paymentSetup?.mode === "unavailable" ? (
        <Alert variant="warning">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.paymentSetupUnavailable}</AlertTitle>
          <AlertDescription>
            <a href={workspaceSetupRetryHref(filters, locale)} className="font-semibold underline underline-offset-4">
              {copy.retryPaymentSetup}
            </a>
          </AlertDescription>
        </Alert>
      ) : null}

      {dashboard.mode === "setup" ? (
        <Alert variant="warning">
          <Settings2 aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.setup}</AlertTitle>
          <AlertDescription>{copy.setupHelp}</AlertDescription>
        </Alert>
      ) : null}

      {dashboard.mode === "error" ? (
        <Alert variant="destructive">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.unavailable}</AlertTitle>
          <AlertDescription>{copy.retry}</AlertDescription>
        </Alert>
      ) : null}

      {parsed.invalid ? (
        <Alert variant="warning">
          <Filter aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.invalidFilters}</AlertTitle>
          <AlertDescription>{copy.defaultPeriod}</AlertDescription>
        </Alert>
      ) : null}

      <DashboardScopeBar dashboard={dashboard} filters={filters} locale={locale} />

      <MetricStrip items={metrics} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(330px,.75fr)]">
        <FinancePulse dashboard={dashboard} locale={locale} />
        <WorkspacePanel
          title={copy.attention}
          description={copy.attentionHelp}
          actions={<>
            {dashboard.attention.length ? <Badge variant="warning">{copy.shown(dashboard.attention.length)}</Badge> : null}
            {context.state === "active" ? <Button asChild variant="outline" size="sm"><Link href="/app/follow-ups">{copy.followUps}</Link></Button> : null}
          </>}
          bodyClassName="px-4 sm:px-5"
        >
          {dashboard.attention.length ? (
            <OperatorAttentionRail
              items={dashboard.attention.map((item) => ({
                title: <span lang="en-US">{item.title}</span>,
                meta: (
                  <>
                    <span lang="en-US">{item.description}</span>
                    <span aria-hidden="true"> · </span>
                    {attentionWhen(item, locale, timeZone)}
                    {item.amountMinor != null && item.currencyCode
                      ? <><span aria-hidden="true"> · </span>{money(item.amountMinor, item.currencyCode, locale)}</>
                      : null}
                  </>
                ),
                href: item.href ?? undefined,
                status: <Badge variant="neutral"><span lang="en-US">{titleCase(item.kind)}</span></Badge>,
              }))}
            />
          ) : (
            <EmptyState
              title={dashboard.mode === "ready" ? copy.noAlerts : copy.noLiveAlerts}
              className="py-10"
            />
          )}
        </WorkspacePanel>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(320px,.75fr)]">
        <PropertyPerformance dashboard={dashboard} locale={locale} />
        <ActivityTimeline dashboard={dashboard} locale={locale} timeZone={timeZone} />
      </div>
    </div>
  );
}

function DashboardScopeBar({
  dashboard,
  filters,
  locale,
}: {
  dashboard: DashboardState;
  locale: AuthEntryLocale;
  filters: DashboardFilters;
}) {
  const copy = DASHBOARD_COPY[locale];
  return (
    <section aria-label={copy.scope} className="border-y bg-card/45 py-3">
      <form action="/app" method="get" className="grid gap-3 px-1 sm:grid-cols-2 xl:grid-cols-[minmax(190px,1.25fr)_minmax(190px,1.1fr)_150px_150px_auto_auto] xl:items-end">
        {locale === "es-MX" ? <input type="hidden" name="lang" value={locale} /> : null}
        <div className="space-y-1.5">
          <Label htmlFor="dashboard-property" className="text-xs text-muted-foreground">{copy.property}</Label>
          <NativeSelect id="dashboard-property" name="propertyId" defaultValue={filters.propertyId ?? ""} className="h-11 bg-card sm:h-9">
            <option value="">{copy.allProperties}</option>
            {dashboard.filters.properties.map((property) => (
              <option key={property.propertyId} value={property.propertyId}>
                {property.name} · {property.currencyCode}
              </option>
            ))}
          </NativeSelect>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="dashboard-book" className="text-xs text-muted-foreground">{copy.book}</Label>
          <NativeSelect id="dashboard-book" name="bookId" defaultValue={filters.accountingBookId ?? ""} className="h-11 bg-card sm:h-9">
            <option value="">{copy.allBooks}</option>
            {dashboard.filters.books.map((book) => (
              <option key={book.accountingBookId} value={book.accountingBookId}>
                {book.name} · {book.currencyCode}
              </option>
            ))}
          </NativeSelect>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="dashboard-from" className="text-xs text-muted-foreground">{copy.from}</Label>
          <Input id="dashboard-from" name="from" type="date" max={filters.toDate} defaultValue={filters.fromDate} className="h-11 bg-card sm:h-9" />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="dashboard-to" className="text-xs text-muted-foreground">{copy.to}</Label>
          <Input
            id="dashboard-to"
            name="to"
            type="date"
            min={filters.fromDate}
            max={new Date().toISOString().slice(0, 10)}
            defaultValue={filters.toDate}
            className="h-11 bg-card sm:h-9"
          />
        </div>

        <div className="flex gap-2 sm:col-span-2 xl:col-span-1">
          <Button type="submit" size="sm">{copy.apply}</Button>
          <Button asChild type="button" variant="ghost" size="sm"><Link href={workspaceHomePath(locale)}>{copy.reset}</Link></Button>
        </div>

        <div className="text-xs text-muted-foreground sm:col-span-2 xl:col-span-1 xl:text-right">
          {copy.propertyCount(dashboard.scope.propertyCount)}
        </div>
      </form>
    </section>
  );
}

function FinancePulse({ dashboard, locale }: { dashboard: DashboardState; locale: AuthEntryLocale }) {
  const copy = DASHBOARD_COPY[locale];
  return (
    <WorkspacePanel
      title={copy.finance}
      description={copy.financeHelp}
      actions={
        <div className="flex items-center gap-2">
          {dashboard.domains.finance ? (
            <Badge variant={dashboard.metrics.openReconciliationExceptions ? "warning" : "success"}>
              {copy.exceptionCount(dashboard.metrics.openReconciliationExceptions)}
            </Badge>
          ) : null}
          <Button asChild variant="ghost" size="sm">
            <Link href="/app/payments">
              {copy.payments} <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
          </Button>
        </div>
      }
      bodyClassName="p-0"
    >
      {dashboard.domains.finance ? (
        dashboard.metrics.currency.length ? (
          <div className="divide-y">
            {dashboard.metrics.currency.map((metric, index) => (
              <div
                key={metric.currencyCode}
                className="grid gap-5 px-5 py-5 sm:grid-cols-[minmax(0,1.25fr)_minmax(160px,.75fr)] sm:items-end sm:px-6"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-muted-foreground">{metric.currencyCode}</span>
                    {index === 0 ? <span className="text-xs text-muted-foreground">{copy.selectedPeriod}</span> : null}
                  </div>
                  <p data-financial-value className="mt-2 text-[2.2rem] font-semibold leading-none tracking-[-0.045em] text-foreground">
                    {money(metric.collectedMinor, metric.currencyCode, locale)}
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground">{copy.rentCollected}</p>
                </div>

                <div className="sm:border-l sm:pl-5">
                  <p data-financial-value className={`text-xl font-semibold tracking-[-0.025em] ${metric.overdueMinor > 0 ? "text-warning" : "text-foreground"}`}>
                    {money(metric.overdueMinor, metric.currencyCode, locale)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">{copy.overdue}</p>
                </div>

              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            title={copy.noBooks}
            description={copy.noBooksHelp}
            action={<Button asChild variant="outline" size="sm"><Link href={workspaceHomePath(locale)}>{copy.resetScope}</Link></Button>}
          />
        )
      ) : (
        <EmptyState
          title={copy.noFinanceRole}
          description={copy.noFinanceHelp}
        />
      )}
    </WorkspacePanel>
  );
}

function PropertyPerformance({ dashboard, locale }: { dashboard: DashboardState; locale: AuthEntryLocale }) {
  const copy = DASHBOARD_COPY[locale];
  return (
    <WorkspacePanel
      title={copy.performance}
      description={copy.performanceHelp}
      actions={
        <Button asChild variant="ghost" size="sm">
          <Link href="/app/properties">
            {copy.browseProperties} <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </Button>
      }
      bodyClassName="p-0"
    >
      {dashboard.propertyPerformance.length ? (
        <div role="region" aria-label="Property performance" tabIndex={0} className="@container overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40">
          <div className="divide-y @xl:hidden">
            {dashboard.propertyPerformance.map((property) => {
              const tenancyDates = recordedTenancyDates(property.totalUnits, property.occupiedUnits, copy);

              return (
                <Link
                  key={property.propertyId}
                  href={"/app/properties/" + property.propertyId}
                  data-mobile-record
                  className="group block px-5 py-4 transition-colors hover:bg-[var(--brand-subtle)] active:bg-[var(--brand-subtle)] sm:px-6"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold tracking-[-0.01em]">{property.propertyName}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{property.currencyCode}</p>
                    </div>
                    <ArrowRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                  </div>

                  <dl className="mt-4 grid grid-cols-3 gap-3 border-t pt-3 text-xs">
                    <div>
                      <dt className="text-muted-foreground">{copy.tenancyDates}</dt>
                      <dd className="mt-1 font-semibold">
                        {tenancyDates.value}
                        {tenancyDates.detail && <span className="mt-1 block font-normal text-muted-foreground">{tenancyDates.detail}</span>}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{copy.overdueColumn}</dt>
                      <dd data-financial-value className={property.overdueMinor && property.overdueMinor > 0 ? "mt-1 font-semibold text-warning" : "mt-1 font-semibold"}>
                        {property.overdueMinor == null ? copy.restricted : money(property.overdueMinor, property.currencyCode, locale)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{copy.openWork}</dt>
                      <dd className="mt-1 font-semibold">{property.openWorkOrders == null ? copy.restricted : property.openWorkOrders}</dd>
                    </div>
                  </dl>
                </Link>
              );
            })}
          </div>

          <table className="hidden w-full border-collapse text-left text-sm @xl:table @xl:min-w-[680px]">
            <thead className="border-b bg-[var(--surface-subtle)]/70 text-xs font-medium text-muted-foreground">
              <tr>
                <th scope="col" className="px-5 py-3 sm:px-6">{copy.property}</th>
                <th scope="col" className="hidden px-4 py-3 @xl:table-cell">{copy.tenancyDates}</th>
                <th scope="col" className="px-4 py-3">{copy.overdueColumn}</th>
                <th scope="col" className="hidden px-4 py-3 @xl:table-cell">{copy.openWork}</th>
                <th scope="col" className="w-12 px-4 py-3"><span className="sr-only">{copy.open}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {dashboard.propertyPerformance.map((property) => {
                const tenancyDates = recordedTenancyDates(property.totalUnits, property.occupiedUnits, copy);

                return (
                  <tr key={property.propertyId} className="group transition-colors hover:bg-[var(--brand-subtle)]">
                    <td className="px-5 py-4 sm:px-6">
                      <Link href={`/app/properties/${property.propertyId}`} className="font-semibold tracking-[-0.01em] group-hover:text-primary">
                        {property.propertyName}
                      </Link>
                      <div className="mt-1 text-xs text-muted-foreground">{property.currencyCode}</div>
                    </td>
                    <td className="hidden px-4 py-4 @xl:table-cell">
                      <span className={tenancyDates.detail ? "font-semibold" : "text-muted-foreground"}>{tenancyDates.value}</span>
                      {tenancyDates.detail && <span className="mt-1 block text-xs text-muted-foreground">{tenancyDates.detail}</span>}
                    </td>
                    <td className="px-4 py-4">
                      {property.overdueMinor == null ? (
                        <span className="text-muted-foreground">{copy.restricted}</span>
                      ) : (
                        <span data-financial-value className={property.overdueMinor > 0 ? "font-semibold text-warning" : "font-medium"}>
                          {money(property.overdueMinor, property.currencyCode, locale)}
                        </span>
                      )}
                    </td>
                    <td className="hidden px-4 py-4 @xl:table-cell">
                      {property.openWorkOrders == null
                        ? <span className="text-muted-foreground">{copy.restricted}</span>
                        : <span className="font-medium">{property.openWorkOrders}</span>}
                    </td>
                    <td className="px-4 py-4 text-right">
                      <Link href={`/app/properties/${property.propertyId}`} aria-label={copy.openProperty(property.propertyName)} className="inline-flex text-muted-foreground transition-colors hover:text-primary">
                        <ArrowRight aria-hidden="true" className="h-4 w-4" />
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={Building2}
          title={copy.noProperties}
          description={copy.noPropertiesHelp}
          action={<Button asChild variant="outline" size="sm"><Link href="/app/properties">{copy.openProperties}</Link></Button>}
        />
      )}
    </WorkspacePanel>
  );
}

function ActivityTimeline({ dashboard, locale, timeZone }: { dashboard: DashboardState; locale: AuthEntryLocale; timeZone: string }) {
  const copy = DASHBOARD_COPY[locale];
  return (
    <WorkspacePanel
      title={copy.activity}
      description={copy.activityHelp}
      bodyClassName="px-5 py-1 sm:px-6"
    >
      {dashboard.activity.length ? (
        <ol className="relative">
          {dashboard.activity.slice(0, 10).map((item, index) => {
            const content = (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold tracking-[-0.01em] group-hover:text-primary"><span lang="en-US">{titleCase(item.actionCode)}</span></p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {item.propertyName} · <span lang="en-US">{titleCase(item.resourceType)} · {titleCase(item.actorType)}</span>
                  </p>
                </div>
                <span className="shrink-0 text-[11px] text-muted-foreground">{timestamp(item.occurredAt, locale, timeZone)}</span>
              </div>
            );
            return <li key={`${item.resourceType}:${item.resourceId}:${item.occurredAt}:${index}`} className="relative grid grid-cols-[14px_minmax(0,1fr)] gap-3 py-4">
              {index < Math.min(dashboard.activity.length, 10) - 1 ? (
                <span aria-hidden="true" className="absolute top-7 bottom-[-1rem] left-[5px] w-px bg-border" />
              ) : null}
              <span aria-hidden="true" className="mt-1.5 h-[11px] w-[11px] rounded-full border-2 border-card bg-primary ring-1 ring-primary/25" />
              {item.href ? <Link href={item.href} className="group min-w-0">{content}</Link> : <div className="min-w-0">{content}</div>}
            </li>;
          })}
        </ol>
      ) : (
        <EmptyState
          icon={CircleCheckBig}
          title={dashboard.mode === "ready" ? copy.noActivity : copy.activityPending}
          description={dashboard.mode === "ready"
            ? copy.activityRecorded
            : copy.activityDisconnected}
          className="py-10"
        />
      )}
    </WorkspacePanel>
  );
}
