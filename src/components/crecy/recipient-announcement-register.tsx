import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CircleAlert } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { LivingShell } from "@/components/living/living-shell";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { getRecipientAnnouncementDetail, getRecipientAnnouncementHistory, type RecipientAnnouncement } from "@/lib/data/announcements";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { portalHref } from "@/lib/portal-href";
import { recipientAnnouncementCopy, recipientAnnouncementHref, recipientAnnouncementPaths, type RecipientAnnouncementSurface } from "./recipient-announcement-links";

const recipientRelationship = { resident: "resident_person", owner: "owner_entity" } as const;

function AnnouncementFrame({ surface, locale, children }: {
  surface: RecipientAnnouncementSurface; locale: AuthEntryLocale; children: React.ReactNode;
}) {
  const content = <div lang={locale} className="space-y-6">{children}</div>;
  return surface === "owner" ? <OwnerShell chromeLocale={locale}>{content}</OwnerShell> : <LivingShell locale={locale}>{content}</LivingShell>;
}

function AnnouncementDate({ item, locale }: { item: RecipientAnnouncement; locale: AuthEntryLocale }) {
  if (!item.publishedAt) return null;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  return <time dateTime={item.publishedAt}>{date.format(new Date(item.publishedAt))}</time>;
}

function AnnouncementContext({ item, locale }: { item: RecipientAnnouncement; locale: AuthEntryLocale }) {
  return <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
    <span>{item.propertyName ?? recipientAnnouncementCopy[locale].management}</span>
    <AnnouncementDate item={item} locale={locale} />
  </p>;
}

export async function RecipientAnnouncementRegister({ surface, query }: {
  surface: RecipientAnnouncementSurface; query: Record<string, string | string[] | undefined>;
}) {
  const locale = authEntryLocale(query.lang);
  const copy = recipientAnnouncementCopy[locale];
  const afterId = queueCursorId(query.after, "all");
  const page = await getRecipientAnnouncementHistory(recipientRelationship[surface], afterId);
  const invalidCursor = Boolean(query.after && !afterId) || page.invalidCursor;
  const registerLink = recipientAnnouncementHref(surface, locale);

  return <AnnouncementFrame surface={surface} locale={locale}>
    <Button asChild variant="ghost" size="sm" className="-ml-2">
      <Link href={portalHref(surface === "owner" ? "/owner" : "/home", locale)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.overview}</Link>
    </Button>
    <PageHeader title={copy.title} description={copy.description} meta={page.mode === "ready" ? copy.total(page.total) : undefined} />
    {page.mode === "setup" && <Alert variant="info"><AlertTitle>{copy.preview}</AlertTitle><AlertDescription>{copy.previewDescription}</AlertDescription></Alert>}
    {page.mode === "error" ? <Alert variant="destructive">
      <CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.unavailable}</AlertTitle>
      <AlertDescription>{copy.retry} {page.requestId ? copy.request(page.requestId) : null}</AlertDescription>
    </Alert> : invalidCursor ? <Alert variant="info">
      <AlertTitle>{copy.pageUnavailable}</AlertTitle>
      <AlertDescription><Link className="font-semibold underline" href={registerLink}>{copy.firstPage}</Link></AlertDescription>
    </Alert> : <section className="overflow-hidden rounded-xl border bg-card" aria-label={copy.title}>
      {page.items.length ? <ul className="divide-y">
        {page.items.map((item) => <li className="space-y-1 px-5 py-4" key={item.deliveryId}>
          <h2 className="break-words font-semibold">
            <Link href={recipientAnnouncementHref(surface, locale, item.deliveryId)} prefetch={false} className="hover:underline" lang={item.locale}>{item.title}</Link>
          </h2>
          <AnnouncementContext item={item} locale={locale} />
        </li>)}
      </ul> : <p className="px-5 py-8 text-sm text-muted-foreground">{copy.empty}</p>}
      {page.mode === "ready" && <QueuePagination path={recipientAnnouncementPaths[surface]} view="all" afterId={afterId} nextId={page.nextId} locale={locale} />}
    </section>}
  </AnnouncementFrame>;
}

export async function RecipientAnnouncementExact({ surface, deliveryId, lang }: {
  surface: RecipientAnnouncementSurface; deliveryId: string; lang?: string | string[];
}) {
  const locale = authEntryLocale(lang);
  const copy = recipientAnnouncementCopy[locale];
  const result = await getRecipientAnnouncementDetail(recipientRelationship[surface], deliveryId);
  if (!result.item && result.mode !== "error") notFound();

  return <AnnouncementFrame surface={surface} locale={locale}>
    <Button asChild variant="ghost" size="sm" className="-ml-2">
      <Link href={recipientAnnouncementHref(surface, locale)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.back}</Link>
    </Button>
    {result.item ? <article className="space-y-4">
      <PageHeader title={<span lang={result.item.locale}>{result.item.title}</span>} />
      <AnnouncementContext item={result.item} locale={locale} />
      <p lang={result.item.locale} className="whitespace-pre-wrap break-words rounded-xl border bg-card p-5 text-sm leading-7">{result.item.bodyText}</p>
    </article> : <Alert variant="destructive">
      <CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.detailUnavailable}</AlertTitle>
      <AlertDescription>{copy.retry} {result.requestId ? copy.request(result.requestId) : null}</AlertDescription>
    </Alert>}
  </AnnouncementFrame>;
}
