import Link from "next/link";
import { ArrowRight, MessageSquareText } from "lucide-react";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { ConversationSummary } from "@/lib/data/messaging";
import { portalHref } from "@/lib/portal-href";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { conversationStatus, conversationTimestamp } from "./living-message-copy";

export function ConversationList({
  items,
  routeBase,
  presentation = "default",
  readLocale = "en-US",
}: {
  items: ConversationSummary[];
  routeBase: string;
  presentation?: "default" | "living" | "owner";
  readLocale?: AuthEntryLocale;
}) {
  const spanish = readLocale === "es-MX";
  if (!items.length) {
    if (presentation === "owner") {
      return (
        <div className="border-y bg-card px-6 py-12 text-center sm:rounded-xl sm:border">
          <MessageSquareText aria-hidden="true" className="mx-auto h-7 w-7 text-primary" />
          <h2 className="mt-4 font-semibold">No correspondence yet</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">Conversations connected to your exact owner relationship will appear in this register.</p>
        </div>
      );
    }

    if (presentation === "living") {
      return (
        <div className="rounded-[1.05rem] border bg-card px-6 py-12 text-center">
          <MessageSquareText aria-hidden="true" className="mx-auto h-7 w-7 text-primary" />
          <h2 className="mt-4 font-semibold">{spanish ? "Aún no hay conversaciones" : "No conversations yet"}</h2>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">{spanish
            ? "Tu equipo de administración todavía no tiene una conversación contigo aquí. Para comunicarte ahora, usa sus datos de contacto."
            : "Your property team doesn’t have a conversation with you here yet. To reach them now, use their contact details."}</p>
        </div>
      );
    }

    return (
      <Card>
        <CardContent className="py-12 text-center">
          <MessageSquareText aria-hidden="true" className="mx-auto h-8 w-8 text-muted-foreground" />
          <h2 className="mt-4 font-semibold">No conversations yet</h2>
          <p className="mt-1 text-sm text-muted-foreground">A conversation appears when an active resident or owner relationship is connected.</p>
        </CardContent>
      </Card>
    );
  }

  if (presentation === "owner") {
    return (
      <section aria-label="Owner correspondence register" className="overflow-hidden border-y bg-card sm:rounded-xl sm:border">
        <div className="hidden grid-cols-[minmax(150px,.65fr)_minmax(170px,.7fr)_minmax(0,1.2fr)_auto] gap-4 border-b bg-[var(--surface-subtle)]/70 px-6 py-3 text-xs font-medium text-muted-foreground md:grid">
          <span>Relationship</span>
          <span>Property / subject</span>
          <span>Latest correspondence</span>
          <span className="text-right">Updated</span>
        </div>
        <div className="divide-y">
          {items.map((item) => (
            <Link
              key={item.conversationId}
              href={`${routeBase}/${item.conversationId}`}
              className="group grid gap-4 px-5 py-5 transition-colors hover:bg-[var(--brand-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6 md:grid-cols-[minmax(150px,.65fr)_minmax(170px,.7fr)_minmax(0,1.2fr)_auto] md:items-center"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-sm font-semibold tracking-[-0.01em] group-hover:text-primary">{item.audienceLabel}</h2>
                  {item.status !== "open" ? <Badge variant="neutral">{item.status}</Badge> : null}
                </div>
                <p className="mt-1 text-xs text-muted-foreground md:hidden">Relationship</p>
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{item.propertyName ?? item.subject}</p>
                <p className="mt-1 text-xs text-muted-foreground">{item.conversationType.replaceAll("_", " ")}</p>
              </div>
              <p className="line-clamp-2 text-sm leading-6 text-muted-foreground">{item.latestMessage?.bodyText ?? "No messages recorded"}</p>
              <div className="flex items-center justify-between gap-3 md:justify-end">
                <time className="text-xs text-muted-foreground">{conversationTimestamp(item.updatedAt)}</time>
                <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
              </div>
            </Link>
          ))}
        </div>
      </section>
    );
  }

  if (presentation === "living") {
    return (
      <div className="overflow-hidden rounded-[1.05rem] border bg-card">
        <div className="divide-y">
          {items.map((item) => (
            <Link
              key={item.conversationId}
              href={portalHref(`${routeBase}/${item.conversationId}`, readLocale)}
              className="group grid gap-3 px-5 py-5 transition-colors hover:bg-[var(--brand-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-6"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate font-semibold tracking-[-0.01em] group-hover:text-primary">{item.audienceLabel}</h2>
                  {item.status !== "open" ? <Badge variant="neutral">{conversationStatus(item.status, readLocale)}</Badge> : null}
                </div>
                <p className="mt-1 truncate text-sm text-foreground/80">{item.latestMessage?.bodyText ?? (spanish ? "Aún no hay mensajes" : "No messages yet")}</p>
                <p className="mt-2 text-xs text-muted-foreground">{item.propertyName ?? item.subject} · {conversationTimestamp(item.updatedAt, readLocale)}</p>
              </div>
              <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
            </Link>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {items.map((item) => (
        // `min-w-0` is load-bearing. This Link is a grid item, and for grid and flex items
        // `min-width: auto` resolves to the automatic minimum size rather than 0 — so the
        // `truncate` (white-space: nowrap) preview text below set the item's floor, the row grew to
        // its full single-line width, and the whole operator inbox laid out at 543px inside a 390px
        // phone. Safari and Chrome do not scroll that; they zoom the entire page out to fit, so
        // every surface on the page rendered at ~72%. The `living` and `owner` branches escaped it
        // because their grids declare `minmax(0,...)` tracks.
        <Link key={item.conversationId} href={`${routeBase}/${item.conversationId}`} className="min-w-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30">
          <Card className="transition-colors hover:bg-muted/30">
            <CardContent className="flex items-center gap-4 p-5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
                <MessageSquareText aria-hidden="true" className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate font-semibold">{item.audienceLabel}</h2>
                  {item.status !== "open" ? <Badge variant="neutral">{item.status}</Badge> : null}
                </div>
                <p className="mt-1 truncate text-sm text-muted-foreground">
                  {item.latestMessage?.bodyText ?? "No messages yet"}
                </p>
                <p className="mt-2 text-xs text-muted-foreground">
                  {item.propertyName ?? item.subject} · {conversationTimestamp(item.updatedAt)}
                </p>
              </div>
              <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
            </CardContent>
          </Card>
        </Link>
      ))}
    </div>
  );
}
