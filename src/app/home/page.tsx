import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  CalendarDays,
  CircleAlert,
  FileText,
  Mail,
  MessageSquareText,
  Phone,
  ReceiptText,
  Wrench,
} from "lucide-react";
import { LivingCommunityIdentity } from "@/components/crecy/living-community-identity";
import { LivingCommunityGallery } from "@/components/living/living-community-gallery";
import { ResidentMoveInChecklist } from "@/components/living/resident-move-in-checklist";
import { LivingShell } from "@/components/living/living-shell";
import { PropertyContactCard, displayPhone } from "@/components/living/property-contact";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { getRecipientAnnouncementPreview } from "@/lib/data/announcements";
import { getResidentBalance, getResidentPaymentSessionOptions } from "@/lib/data/finance";
import { getResidentLivingCommunityPresentations } from "@/lib/data/living-community";
import { getResidentMaintenanceWorkspace } from "@/lib/data/maintenance";
import { getConversationWorkspace } from "@/lib/data/messaging";
import { getResidentMoveInChecklist } from "@/lib/data/resident-move-in";
import { portalHref } from "@/lib/portal-href";
import { recipientAnnouncementCopy, recipientAnnouncementHref } from "@/components/crecy/recipient-announcement-links";
import { homeLabel, unitPart } from "@/lib/format/home-label";
import { residentHomeCopy, residentHomePaymentStatus } from "./resident-home-copy";
import { receiptHistoryPath, receiptLanguageHref } from "./receipts/receipt-presentation";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Home", "Inicio");

export const dynamic = "force-dynamic";

const money = (amount: number, currency: string, locale: AuthEntryLocale) => new Intl.NumberFormat(locale, {
  style: "currency",
  currency,
}).format(amount / 100);

const shortDate = (value: string, locale: AuthEntryLocale) => new Intl.DateTimeFormat(locale, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
}).format(new Date(`${value}T12:00:00.000Z`));

/**
 * Today's calendar date in the westernmost time zone Crecy serves. A charge is only called past due
 * once its due date has ended everywhere, so nobody sees "Past due" while it is still the due date
 * where they live.
 */
const residentToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Honolulu" }).format(new Date());

export default async function ResidentHomePage({ searchParams }: {
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [params, summary, announcements, maintenance, conversations, communities, moveIns, paymentOptions] = await Promise.all([
    searchParams,
    getResidentBalance(),
    getRecipientAnnouncementPreview("resident_person", 3),
    getResidentMaintenanceWorkspace(),
    getConversationWorkspace(),
    getResidentLivingCommunityPresentations(),
    getResidentMoveInChecklist(),
    getResidentPaymentSessionOptions(),
  ]);

  const locale = authEntryLocale(params.lang);
  const copy = residentHomeCopy[locale];
  const home = summary.items.find((item) => item.tenancyStatus !== "closed");
  const pastTenancies = summary.items.filter((item) => item.tenancyStatus === "closed");
  const community = home
    ? communities.items.find((item) => item.tenancyId === home.tenancyId)
    : undefined;
  const openMaintenance = maintenance.summary.open;
  const openConversations = conversations.items.filter((item) => item.status === "open").length;
  const today = residentToday();
  const paymentOption = home ? paymentOptions.options.find((option) => option.tenancyId === home.tenancyId) : undefined;
  // Only a confirmed answer hides online payment: the home still offers it when the lookup failed.
  const payOffline = paymentOptions.mode === "ready" && paymentOption !== undefined && !paymentOption.availableMethods.length;
  const pastDue = Boolean(home?.nextDueDate && home.nextDueStatus !== "scheduled" && home.nextDueDate < today);
  const pastDueCharges = pastDue ? paymentOption?.charges.filter((charge) => charge.dueDate < today) ?? [] : [];
  const pastDueTotalMinor = pastDueCharges.reduce((total, charge) => total + charge.remainingMinor, 0);
  const messageHrefFor = (tenancyId: string) => {
    const open = conversations.items.filter((item) => item.status === "open");
    const conversation = open.find((item) => item.tenancyId === tenancyId) ?? open[0];
    return conversation ? portalHref(`/messages/${conversation.conversationId}`, locale) : null;
  };

  return (
    <LivingShell locale={locale}>
      <div lang={locale} className="space-y-6 sm:space-y-7">
        <header className="max-w-2xl">
          <h1 className="text-[2rem] font-semibold leading-[1.08] tracking-[-0.04em] text-foreground sm:text-[2.35rem]">
            {copy.welcome}
          </h1>
          <p className="mt-2.5 text-sm leading-6 text-muted-foreground sm:text-[0.9375rem]">
            {copy.intro}
          </p>
        </header>

        {summary.mode === "setup" ? (
          <Alert variant="info">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.previewDetail}</AlertDescription>
          </Alert>
        ) : null}

        {summary.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.unavailable}</AlertTitle>
            <AlertDescription>{copy.retry}{summary.requestId ? ` ${copy.request(summary.requestId)}` : null}</AlertDescription>
          </Alert>
        ) : null}

        {moveIns.map((moveIn) => <ResidentMoveInChecklist key={moveIn.tenancyId} moveIn={moveIn} locale={locale} messageHref={messageHrefFor(moveIn.tenancyId)} />)}
        <div className="flex flex-wrap gap-x-5">
          <Link href={portalHref("/home/inspections", locale)} className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline">
            {copy.inspections}
          </Link>
          <Link href={portalHref("/home/move-out", locale)} className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline">
            {copy.moveOut}
          </Link>
        </div>

        {home ? (
          <>
            <LivingCommunityIdentity
              title={community?.displayName ?? home.propertyName}
              subtitle={[
                unitPart(home.propertyName, home.unitCode, locale),
                community?.publicAddressText,
              ].filter(Boolean).join(" · ")}
              media={community?.heroImageUrl ? (
                <Image
                  src={community.heroImageUrl}
                  alt=""
                  fill
                  unoptimized
                  priority
                  sizes="(min-width: 1024px) 1100px, 100vw"
                  className="object-cover"
                />
              ) : undefined}
              badge={<Badge className="border-white/20 bg-black/15 text-white backdrop-blur-sm">{community?.isDemo ? copy.demoCommunity : copy.home}</Badge>}
              action={
                <Button asChild variant="secondary" size="sm" className="bg-white text-[#05603e] hover:bg-white/90">
                  <Link href={portalHref("/documents", locale)}>{copy.documents}</Link>
                </Button>
              }
            />

            <section
              aria-labelledby="resident-balance-title"
              className="overflow-hidden rounded-[1.1rem] border bg-card shadow-[var(--shadow-panel)]"
            >
              <div className="grid md:grid-cols-[1.15fr_.85fr]">
                <div className="px-5 py-5 sm:px-6 sm:py-6">
                  <p id="resident-balance-title" className="text-sm font-medium text-muted-foreground">{copy.balance}</p>
                  <p data-financial-value className="mt-2 text-[2.45rem] font-semibold leading-none tracking-[-0.05em] text-foreground">
                    {money(home.balanceMinor, home.currencyCode, locale)}
                  </p>
                  <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
                    <span>{home.currencyCode}</span>
                    {payOffline ? null : <Link href={portalHref("/payments/new", locale)} className="font-semibold text-primary hover:underline">{copy.paymentOptions}</Link>}
                  </div>
                </div>

                <div className="border-t bg-[var(--brand-subtle)] px-5 py-5 md:border-l md:border-t-0 sm:px-6 sm:py-6">
                  <div className={`flex items-center gap-2 text-sm font-medium ${pastDue ? "text-destructive" : "text-muted-foreground"}`}>
                    {pastDue
                      ? <CircleAlert aria-hidden="true" className="h-4 w-4" />
                      : <CalendarDays aria-hidden="true" className="h-4 w-4 text-primary" />}
                    {pastDue ? copy.pastDue : copy.upcomingPayment}
                  </div>
                  <p data-financial-value className="mt-2 text-2xl font-semibold tracking-[-0.035em]">
                    {home.nextDueAmountMinor !== null ? money(home.nextDueAmountMinor, home.currencyCode, locale) : copy.noScheduledPayment}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {home.nextDueDate
                      ? pastDue ? copy.wasDue(shortDate(home.nextDueDate, locale)) : copy.due(shortDate(home.nextDueDate, locale))
                      : copy.nextChargeNotPosted}
                  </p>
                  {pastDueCharges.length > 1 ? (
                    <p className="mt-1 text-xs font-medium text-destructive">
                      {copy.pastDueTotal(money(pastDueTotalMinor, home.currencyCode, locale), pastDueCharges.length)}
                    </p>
                  ) : null}
                  {payOffline ? (
                    <div className="mt-5 rounded-lg border bg-card px-4 py-3">
                      <p className="text-sm font-semibold">{copy.payDirectly}</p>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">{copy.payDirectlyDetail}</p>
                      {community?.leasingPhoneE164 || community?.leasingEmail ? (
                        <div className="mt-2 flex flex-wrap gap-x-4 text-sm">
                          {community.leasingPhoneE164 ? (
                            <a href={`tel:${community.leasingPhoneE164}`} className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-primary hover:underline">
                              <Phone aria-hidden="true" className="h-4 w-4" />{displayPhone(community.leasingPhoneE164)}
                            </a>
                          ) : null}
                          {community.leasingEmail ? (
                            <a href={`mailto:${community.leasingEmail}`} className="inline-flex min-h-11 items-center gap-1.5 break-all font-semibold text-primary hover:underline">
                              <Mail aria-hidden="true" className="h-4 w-4" />{community.leasingEmail}
                            </a>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <Button asChild className="mt-5 w-full sm:w-auto">
                      <Link href={portalHref("/payments/new", locale)}>
                        {copy.makePayment} <ArrowRight aria-hidden="true" className="h-4 w-4" />
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            </section>
          </>
        ) : summary.mode === "error" || moveIns.length || pastTenancies.length ? null : (
          <Alert variant="warning">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.noActiveHome}</AlertTitle>
            <AlertDescription>{copy.noActiveHomeDetail}</AlertDescription>
          </Alert>
        )}

        {pastTenancies.length ? (
          <section aria-labelledby="past-tenancy-balances" className="rounded-xl border bg-card px-5 py-4">
            <h2 id="past-tenancy-balances" className="font-semibold">{copy.pastBalances}</h2>
            <ul className="mt-2 divide-y">
              {pastTenancies.map((item) => (
                <li key={item.tenancyId} className="flex items-center justify-between gap-4 py-2 text-sm">
                  <span>{homeLabel(item.propertyName, item.unitCode, locale)}</span>
                  <span data-financial-value>{money(item.balanceMinor, item.currencyCode, locale)}</span>
                </li>
              ))}
            </ul>
            {pastTenancies.some((item) => item.nextDueAmountMinor && item.nextDueAmountMinor > 0) ? (
              <Link href={portalHref("/payments/new", locale)} className="text-sm font-semibold text-primary hover:underline">{copy.paymentOptions}</Link>
            ) : null}
          </section>
        ) : null}

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.05fr)_minmax(300px,.95fr)]">
          <section aria-labelledby="resident-needs-title" className="overflow-hidden rounded-xl border bg-card">
            <header className="border-b px-5 py-4 sm:px-6">
              <h2 id="resident-needs-title" className="text-base font-semibold tracking-[-0.015em]">{copy.home}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{copy.homeDetail}</p>
            </header>
            <div className="divide-y">
              <ResidentTaskRow
                href={portalHref("/maintenance", locale)}
                icon={Wrench}
                title={copy.maintenance}
                detail={maintenance.mode === "error"
                  ? copy.temporarilyUnavailable
                  : openMaintenance
                    ? copy.openRequests(openMaintenance)
                    : copy.noOpenRequests}
              />
              <ResidentTaskRow
                href={portalHref("/messages", locale)}
                icon={MessageSquareText}
                title={copy.messages}
                detail={conversations.mode === "error"
                  ? copy.temporarilyUnavailable
                  : openConversations
                    ? copy.openConversations(openConversations)
                    : copy.contactTeam}
              />
              <ResidentTaskRow
                href={portalHref("/documents", locale)}
                icon={FileText}
                title={copy.documents}
                detail={copy.documentsDetail}
              />
            </div>
          </section>

          <section aria-labelledby="community-updates-title" className="overflow-hidden rounded-xl border bg-card">
            <header className="flex items-start justify-between gap-4 border-b px-5 py-4 sm:px-6">
              <div>
                <h2 id="community-updates-title" className="text-base font-semibold tracking-[-0.015em]">{copy.communityUpdates}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{copy.communityUpdatesDetail}</p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {announcements.total > 0 && <Badge variant="default">{new Intl.NumberFormat(locale).format(announcements.total)}</Badge>}
                <Link href={recipientAnnouncementHref("resident", locale)} className="text-sm font-semibold text-primary hover:underline">
                  {recipientAnnouncementCopy[locale].history}
                </Link>
              </div>
            </header>

            {announcements.mode === "error" ? (
              <div className="px-5 py-7 sm:px-6">
                <p className="text-sm font-medium text-destructive">{copy.updatesUnavailable}</p>
                {announcements.requestId ? <p className="mt-1 text-xs text-muted-foreground">{copy.request(announcements.requestId)}</p> : null}
              </div>
            ) : announcements.items.length ? (
              <div className="divide-y">
                {announcements.items.map((item) => (
                  <article key={item.deliveryId} className="px-5 py-4 sm:px-6">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-xs font-medium text-primary">{item.propertyName ?? copy.management}</p>
                      {item.publishedAt && <time dateTime={item.publishedAt} className="text-[11px] text-muted-foreground">
                        {new Date(item.publishedAt).toLocaleDateString(locale, { timeZone: "UTC" })}
                      </time>}
                    </div>
                    <h3 className="mt-2 text-sm font-semibold">
                      <Link href={recipientAnnouncementHref("resident", locale, item.deliveryId)} prefetch={false} className="hover:underline" lang={item.locale}>{item.title}</Link>
                    </h3>
                    <p lang={item.locale} className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{item.bodyText}</p>
                  </article>
                ))}
              </div>
            ) : (
              <div className="px-5 py-8 sm:px-6">
                <p className="text-sm font-medium">{copy.noUpdates}</p>
                <p className="mt-1 text-sm text-muted-foreground">{copy.noUpdatesDetail}</p>
              </div>
            )}
          </section>
        </div>

        {home ? <PropertyContactCard contact={community} locale={locale} /> : null}

        {community ? <LivingCommunityGallery community={community} /> : null}

        <section aria-labelledby="recent-payments-title" className="overflow-hidden rounded-xl border bg-card">
          <header className="flex items-start justify-between gap-4 border-b px-5 py-4 sm:px-6">
            <div>
              <h2 id="recent-payments-title" className="text-base font-semibold tracking-[-0.015em]">{copy.recentPayments}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{copy.receiptDetail}</p>
            </div>
            <div className="flex flex-wrap justify-end gap-1">
              <Button asChild variant="ghost" size="sm"><Link href={receiptLanguageHref(receiptHistoryPath, locale)}>{copy.receiptHistory}</Link></Button>
              <Button asChild variant="ghost" size="sm"><Link href={portalHref("/payments/new", locale)}>{copy.payments}</Link></Button>
            </div>
          </header>

          {summary.payments.length ? (
            <div className="divide-y">
              {summary.payments.slice(0, 4).map((payment) => (
                <div key={payment.paymentId} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                  <div className="flex min-w-0 items-start gap-3">
                    <ReceiptText aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p data-financial-value className="font-semibold">{money(payment.amountMinor, payment.currencyCode, locale)}</p>
                      <p className="mt-1 truncate text-xs text-muted-foreground">
                        {payment.receivedAt || payment.status === "pending" || payment.status === "created" ? (
                          <>
                            {payment.receivedAt ? new Date(payment.receivedAt).toLocaleDateString(locale) : copy.awaitingConfirmation}
                            <span aria-hidden="true"> · </span>
                          </>
                        ) : null}
                        {payment.publicReference}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 sm:justify-end">
                    {payment.receiptDocumentId ? (
                      <Button asChild size="sm" variant="ghost">
                        <Link href={receiptLanguageHref(`/receipts/${payment.receiptDocumentId}`, locale, { from: "resident-home" })}>
                          {copy.receipt} <ArrowRight aria-hidden="true" className="h-4 w-4" />
                        </Link>
                      </Button>
                    ) : payment.status === "failed" ? (
                      <>
                        <Badge variant="warning">{copy.failed}</Badge>
                        <Button asChild size="sm" variant="outline">
                          <Link href={`/payments/new?${new URLSearchParams({ retry: payment.paymentId, ...(locale === "es-MX" ? { lang: locale } : {}) })}`}>{copy.tryAgain}</Link>
                        </Button>
                      </>
                    ) : (
                      <Badge variant="warning">{residentHomePaymentStatus(locale, payment.status)}</Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="px-5 py-8 text-sm text-muted-foreground sm:px-6">
              {summary.mode === "error" ? copy.paymentsUnavailable : copy.noPayments}
            </div>
          )}
        </section>
      </div>
    </LivingShell>
  );
}

function ResidentTaskRow({
  href,
  icon: Icon,
  title,
  detail,
}: {
  href: string;
  icon: typeof Wrench;
  title: string;
  detail: string;
}) {
  return (
    <Link
      href={href}
      className="group grid grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-3 px-5 py-4 transition-colors hover:bg-[var(--brand-subtle)] sm:px-6"
    >
      <Icon aria-hidden="true" className="h-5 w-5 text-primary" />
      <div className="min-w-0">
        <p className="text-sm font-semibold tracking-[-0.01em]">{title}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">{detail}</p>
      </div>
      <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
    </Link>
  );
}
