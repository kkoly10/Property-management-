import Link from "next/link";
import {
  ArrowRight,
  CircleAlert,
  CircleCheckBig,
  FileCheck2,
  House,
  ReceiptText,
} from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { OwnerFinancialBand } from "@/components/crecy/owner-financial-band";
import { PageHeader } from "@/components/crecy/page-header";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { getRecipientAnnouncementPreview } from "@/lib/data/announcements";
import { getOwnerApprovalWorkspace } from "@/lib/data/owner-approvals";
import { getOwnerPropertyOccupancy } from "@/lib/data/owner-occupancy";
import { getOwnerStatementWorkspace, type OwnerStatementSummary } from "@/lib/data/owner-statements";
import { portalHref } from "@/lib/portal-href";
import { recipientAnnouncementCopy, recipientAnnouncementHref } from "@/components/crecy/recipient-announcement-links";
import { ownerOverviewCopy } from "./owner-overview-copy";
import { ownerStatementHref } from "./statements/statement-paths";
import { localizedTitle } from "@/lib/page-title";
import { homeLabel } from "@/lib/format/home-label";

export const generateMetadata = localizedTitle("Owner overview", "Resumen del propietario");

export const dynamic = "force-dynamic";

const money = (amountMinor: number, currency: string, locale: AuthEntryLocale) => new Intl.NumberFormat(locale, {
  style: "currency",
  currency,
}).format(amountMinor / 100);

const period = (item: OwnerStatementSummary, locale: AuthEntryLocale) => {
  const format = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return `${format.format(new Date(`${item.periodStart}T12:00:00.000Z`))} – ${format.format(new Date(`${item.periodEnd}T12:00:00.000Z`))}`;
};

export default async function OwnerHomePage({ searchParams }: {
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [params, approvals, statements, announcements, occupancy] = await Promise.all([
    searchParams,
    getOwnerApprovalWorkspace("pending", null, 5),
    getOwnerStatementWorkspace(),
    getRecipientAnnouncementPreview("owner_entity", 4),
    getOwnerPropertyOccupancy(),
  ]);

  const locale = authEntryLocale(params.lang);
  const copy = ownerOverviewCopy[locale];
  const latestStatement = [...statements.items].sort(
    (a, b) => new Date(b.finalizedAt).getTime() - new Date(a.finalizedAt).getTime(),
  )[0];

  const pendingApprovals = approvals.items;
  const pendingApprovalCount = approvals.summary.pending;
  const ownerName = latestStatement?.ownerName ?? approvals.items[0]?.ownerName ?? copy.portal;
  const recentStatements = [...statements.items]
    .sort((a, b) => new Date(b.finalizedAt).getTime() - new Date(a.finalizedAt).getTime())
    .slice(0, 6);
  const recentRemittances = [...statements.remittances]
    .sort((a, b) => b.paidOn.localeCompare(a.paidOn))
    .slice(0, 6);
  const requestId = approvals.requestId ?? statements.requestId;

  return (
    <OwnerShell chromeLocale={locale}>
      <div lang={locale} className="space-y-7">
        <PageHeader
          context={ownerName}
          title={copy.overview}
          description={copy.intro}
          meta={latestStatement ? `${copy.latestStatement} · ${latestStatement.propertyName} · ${period(latestStatement, locale)}` : undefined}
        />

        {approvals.mode === "setup" || statements.mode === "setup" ? (
          <Alert variant="info">
            <FileCheck2 aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.previewDetail}</AlertDescription>
          </Alert>
        ) : null}

        {approvals.mode === "error" || statements.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.unavailable}</AlertTitle>
            <AlertDescription>{copy.retry}{requestId ? ` ${copy.request(requestId)}` : null}</AlertDescription>
          </Alert>
        ) : null}

        {latestStatement ? (
          <OwnerFinancialBand
            label={copy.financialSummary}
            period={
              <span>
                {copy.latestStatement}
                <span aria-hidden="true"> · </span>
                {latestStatement.propertyName}
                <span aria-hidden="true"> · </span>
                {period(latestStatement, locale)}
                <span aria-hidden="true"> · </span>
                {latestStatement.currencyCode}
              </span>
            }
            metrics={[
              {
                label: copy.netOwnerPosition,
                value: money(latestStatement.netOwnerPositionMinor, latestStatement.currencyCode, locale),
                detail: copy.finalizedVersion(latestStatement.versionNumber),
                tone: "finance",
              },
              {
                label: copy.periodIncome,
                value: money(latestStatement.incomeMinor, latestStatement.currencyCode, locale),
                detail: copy.postedIncome,
              },
              {
                label: copy.operatingExpenses,
                value: money(latestStatement.expenseMinor, latestStatement.currencyCode, locale),
                detail: copy.managementFees(money(latestStatement.managementFeeMinor, latestStatement.currencyCode, locale)),
              },
              {
                label: copy.currentOwnerPayable,
                value: money(latestStatement.ownerPayableMinor, latestStatement.currencyCode, locale),
                detail: copy.recordedRemittances(money(latestStatement.remittedMinor, latestStatement.currencyCode, locale)),
                tone: "finance",
              },
            ]}
          />
        ) : statements.mode !== "error" ? (
          <section className="border-y bg-card/55 px-5 py-7 sm:px-6">
            <p className="text-sm font-semibold">{copy.noStatementYet}</p>
            <p className="mt-1 text-sm text-muted-foreground">{copy.noStatementYetDetail}</p>
          </section>
        ) : null}

        {occupancy.items.length ? (
          <WorkspacePanel title={copy.occupancy} description={copy.occupancyDetail} bodyClassName="p-0">
            <ul aria-label={copy.occupancy} className="divide-y">
              {occupancy.items.map((item) => (
                <li key={item.propertyId} className="flex items-center justify-between gap-4 px-5 py-4 sm:px-6">
                  <div className="flex min-w-0 items-center gap-3">
                    <House aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <p className="truncate font-semibold">{item.propertyName}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-semibold">{item.totalUnits ? copy.occupiedOf(item.occupiedUnits, item.totalUnits) : copy.noUnits}</p>
                    {item.totalUnits ? <p className="text-xs text-muted-foreground">{copy.vacant(item.vacantUnits)}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          </WorkspacePanel>
        ) : null}

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(330px,.65fr)]">
          <WorkspacePanel
            title={copy.finalizedStatements}
            description={copy.statementScope}
            actions={<Link href={ownerStatementHref(locale)} className="text-sm font-semibold text-primary hover:underline">{copy.statementHistory}</Link>}
            bodyClassName="p-0"
            className="scroll-mt-28"
          >
            <div id="statements" className="scroll-mt-28">
              {recentStatements.length ? (
                /* An owner opening this on a phone saw the property and the period, and not one of
                   the three figures they came for. Narrow containers keep the payable — the number
                   that says what is coming to them — and fold income and net position underneath
                   the property, each still labelled in words. */
                <div role="region" aria-label={copy.recentStatements} tabIndex={0} className="@container overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40">
                  <div className="divide-y @xl:hidden">
                    {recentStatements.map((item) => (
                      <Link
                        key={item.statementSnapshotId}
                        href={ownerStatementHref(locale, item.statementSnapshotId)}
                        data-mobile-record
                        className="group block px-5 py-4 transition-colors hover:bg-[var(--brand-subtle)] active:bg-[var(--brand-subtle)] sm:px-6"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-semibold tracking-[-0.01em]">{item.propertyName}</p>
                            <p className="mt-1 text-xs leading-5 text-muted-foreground">{period(item, locale)} · {item.currencyCode} · v{item.versionNumber}</p>
                          </div>
                          <ArrowRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                        </div>

                        <div className="mt-4 rounded-lg border border-[var(--finance-accent)]/20 bg-[var(--finance-soft)] px-4 py-3">
                          <p className="text-[0.7rem] font-medium uppercase tracking-wide text-muted-foreground">{copy.ownerPayable}</p>
                          <p data-financial-value className="mt-1 text-xl font-semibold text-[var(--finance-accent)]">
                            {money(item.ownerPayableMinor, item.currencyCode, locale)}
                          </p>
                        </div>

                        <dl className="mt-3 grid grid-cols-2 gap-3 text-xs">
                          <div>
                            <dt className="text-muted-foreground">{copy.income}</dt>
                            <dd data-financial-value className="mt-1 font-semibold">{money(item.incomeMinor, item.currencyCode, locale)}</dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">{copy.netPosition}</dt>
                            <dd data-financial-value className="mt-1 font-semibold">{money(item.netOwnerPositionMinor, item.currencyCode, locale)}</dd>
                          </div>
                        </dl>
                      </Link>
                    ))}
                  </div>

                  <table className="hidden w-full border-collapse text-left text-sm @xl:table @xl:min-w-[680px]">
                    <thead className="border-b bg-[var(--surface-subtle)]/70 text-xs font-medium text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-5 py-3 sm:px-6">{copy.propertyPeriod}</th>
                        <th scope="col" className="hidden px-4 py-3 @xl:table-cell">{copy.income}</th>
                        <th scope="col" className="hidden px-4 py-3 @xl:table-cell">{copy.netPosition}</th>
                        <th scope="col" className="px-4 py-3">{copy.ownerPayable}</th>
                        <th scope="col" className="w-12 px-4 py-3"><span className="sr-only">{copy.open}</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {recentStatements.map((item) => (
                        <tr key={item.statementSnapshotId} className="group transition-colors hover:bg-[var(--brand-subtle)]">
                          <td className="px-5 py-4 sm:px-6">
                            <Link href={ownerStatementHref(locale, item.statementSnapshotId)} className="font-semibold tracking-[-0.01em] group-hover:text-primary">
                              {item.propertyName}
                            </Link>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {period(item, locale)} · {item.currencyCode} · v{item.versionNumber}
                            </div>
                            <div className="mt-1.5 text-xs text-muted-foreground @xl:hidden">
                              {copy.income} <span data-financial-value className="font-medium text-foreground">{money(item.incomeMinor, item.currencyCode, locale)}</span>
                              {" · "}
                              {copy.net} <span data-financial-value className="font-medium text-[var(--finance-accent)]">{money(item.netOwnerPositionMinor, item.currencyCode, locale)}</span>
                            </div>
                          </td>
                          <td data-financial-value className="hidden px-4 py-4 font-medium @xl:table-cell">{money(item.incomeMinor, item.currencyCode, locale)}</td>
                          <td data-financial-value className="hidden px-4 py-4 font-semibold text-[var(--finance-accent)] @xl:table-cell">{money(item.netOwnerPositionMinor, item.currencyCode, locale)}</td>
                          <td data-financial-value className="px-4 py-4 font-medium">{money(item.ownerPayableMinor, item.currencyCode, locale)}</td>
                          <td className="px-4 py-4 text-right">
                            <Link href={ownerStatementHref(locale, item.statementSnapshotId)} aria-label={copy.openStatement(item.propertyName)} className="inline-flex text-muted-foreground transition-colors hover:text-primary">
                              <ArrowRight aria-hidden="true" className="h-4 w-4" />
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : statements.mode === "error" ? (
                <p className="px-5 py-6 text-sm text-destructive">{copy.statementsUnavailable}</p>
              ) : (
                <EmptyState
                  icon={FileCheck2}
                  title={copy.noStatements}
                  description={copy.noStatementsDetail}
                  className="py-12"
                />
              )}
            </div>
          </WorkspacePanel>

          <WorkspacePanel
            title={copy.decisions}
            description={approvals.mode === "error" ? copy.decisionsUnavailable : pendingApprovalCount
              ? copy.pendingCount(pendingApprovalCount) : copy.noDecisions}
            actions={<Link href={portalHref("/owner/approvals", locale)} className="text-sm font-semibold text-primary hover:underline">{copy.viewApprovals}</Link>}
            bodyClassName="p-0"
            className="scroll-mt-28"
          >
            <div id="approvals" className="scroll-mt-28">
              {pendingApprovals.length ? (
                <div className="divide-y">
                  {pendingApprovals.map((item) => (
                    <Link
                      key={item.approvalRequestId}
                      href={portalHref(`/owner/approvals/${item.approvalRequestId}`, locale)}
                      className="group block px-5 py-4 transition-colors hover:bg-[var(--brand-subtle)]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold tracking-[-0.01em]">{item.scope}</p>
                          <p className="mt-1 text-xs leading-5 text-muted-foreground">
                            {homeLabel(item.propertyName, item.unitCode, locale)}
                            <span aria-hidden="true"> · </span>
                            {item.workOrderReference}
                          </p>
                          {item.amountMinor !== null && item.currencyCode ? (
                            <p data-financial-value className="mt-2 text-sm font-semibold text-[var(--finance-accent)]">
                              {money(item.amountMinor, item.currencyCode, locale)}
                            </p>
                          ) : null}
                        </div>
                        <Badge variant="warning">{copy.pending}</Badge>
                      </div>
                      <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                        <span>{new Date(item.requestedAt).toLocaleDateString(locale)}</span>
                        <span className="font-semibold text-primary group-hover:underline">{copy.review}</span>
                      </div>
                    </Link>
                  ))}
                </div>
              ) : approvals.mode !== "error" ? (
                <EmptyState
                  icon={CircleCheckBig}
                  title={copy.nothingToApprove}
                  description={copy.nothingToApproveDetail}
                  className="py-10"
                />
              ) : null}
            </div>
          </WorkspacePanel>
        </div>

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(320px,.95fr)]">
          <WorkspacePanel
            title={copy.distributions}
            description={copy.distributionsDetail}
            actions={
              <Button asChild size="sm" variant="outline">
                <Link href={portalHref("/owner/distributions", locale)}>{copy.distributionHistory}</Link>
              </Button>
            }
            bodyClassName="p-0"
            className="scroll-mt-28"
          >
            <div id="remittances" className="scroll-mt-28">
              {recentRemittances.length ? (
                <div className="divide-y">
                  {recentRemittances.map((item) => (
                    <div key={item.remittanceId} className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-6">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <ReceiptText aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
                          <p className="truncate text-sm font-semibold">{item.propertyName ?? item.publicReference}</p>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {copy.paid(new Date(`${item.paidOn}T12:00:00.000Z`).toLocaleDateString(locale, { timeZone: "UTC" }))}
                          {item.externalReference ? <><span aria-hidden="true"> · </span>{item.externalReference}</> : null}
                          <span aria-hidden="true"> · </span>{item.publicReference}
                        </p>
                      </div>
                      <p data-financial-value className="text-lg font-semibold tracking-[-0.02em] text-[var(--finance-accent)]">
                        {money(item.amountMinor, item.currencyCode, locale)}
                      </p>
                    </div>
                  ))}
                </div>
              ) : statements.mode === "error" ? (
                <p className="px-5 py-6 text-sm text-destructive">{copy.distributionsUnavailable}</p>
              ) : (
                <EmptyState
                  icon={ReceiptText}
                  title={copy.noDistributions}
                  description={copy.noDistributionsDetail}
                  className="py-10"
                />
              )}
            </div>
          </WorkspacePanel>

          <WorkspacePanel
            title={copy.propertyTeam}
            description={copy.propertyTeamDetail}
            actions={<Link href={recipientAnnouncementHref("owner", locale)} className="text-sm font-semibold text-primary hover:underline">
              {recipientAnnouncementCopy[locale].history}
            </Link>}
            bodyClassName="p-0"
          >
            {announcements.mode === "error" ? (
              <div className="px-5 py-6">
                <p className="text-sm font-medium text-destructive">{copy.noticesUnavailable}</p>
                {announcements.requestId ? <p className="mt-1 text-xs text-muted-foreground">{copy.request(announcements.requestId)}</p> : null}
              </div>
            ) : announcements.items.length ? (
              <div className="divide-y">
                {announcements.items.map((item) => (
                  <article key={item.deliveryId} className="px-5 py-4">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-xs font-medium text-primary">{item.propertyName ?? copy.management}</p>
                      {item.publishedAt && <time dateTime={item.publishedAt} className="text-[11px] text-muted-foreground">
                        {new Date(item.publishedAt).toLocaleDateString(locale, { timeZone: "UTC" })}
                      </time>}
                    </div>
                    <h3 className="mt-2 text-sm font-semibold">
                      <Link href={recipientAnnouncementHref("owner", locale, item.deliveryId)} prefetch={false} className="hover:underline" lang={item.locale}>{item.title}</Link>
                    </h3>
                    <p lang={item.locale} className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{item.bodyText}</p>
                  </article>
                ))}
              </div>
            ) : (
              <div className="px-5 py-8">
                <p className="text-sm font-medium">{copy.noNotices}</p>
                <p className="mt-1 text-sm text-muted-foreground">{copy.noNoticesDetail}</p>
              </div>
            )}
          </WorkspacePanel>
        </div>

        <div className="flex flex-wrap gap-2 border-t pt-5">
          <Button asChild variant="outline" size="sm"><Link href={portalHref("/owner/documents", locale)}>{copy.documents}</Link></Button>
          <Button asChild variant="outline" size="sm"><Link href="/owner/messages">{copy.messages}</Link></Button>
          <Button asChild variant="ghost" size="sm"><Link href={portalHref("/owner/preferences", locale)}>{copy.notificationPreferences}</Link></Button>
        </div>
      </div>
    </OwnerShell>
  );
}
