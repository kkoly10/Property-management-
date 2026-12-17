import Link from "next/link";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import {
  conversationNotificationPaths,
  getConversationNotifications,
  type ConversationNotificationAudience,
} from "@/lib/data/conversation-notifications";
import { portalHref } from "@/lib/portal-href";
import { conversationMessageAnchor } from "@/lib/validation/messaging";

const notificationTitle = {
  "en-US": "Message notifications",
  "es-MX": "Notificaciones de mensajes",
};

export function MessageNotificationsLink({ audience, locale }: {
  audience: ConversationNotificationAudience;
  locale?: AuthEntryLocale;
}) {
  const spanish = audience === "resident" && locale === "es-MX";
  const query = spanish ? { view: "notifications", lang: locale } : { view: "notifications" };
  return <Button asChild variant="outline" size="sm">
    <Link href={{ pathname: conversationNotificationPaths[audience], query }}>{notificationTitle[spanish ? "es-MX" : "en-US"]}</Link>
  </Button>;
}

export async function ConversationNotifications({ audience, organizationId = null, after, locale }: {
  audience: ConversationNotificationAudience;
  organizationId?: string | null;
  after?: string | string[];
  locale?: AuthEntryLocale;
}) {
  const path = conversationNotificationPaths[audience];
  const page = await getConversationNotifications(audience, organizationId, after);
  const spanish = audience === "resident" && locale === "es-MX";
  const readLocale = spanish ? "es-MX" : "en-US";
  const timeFormat = new Intl.DateTimeFormat(readLocale, { dateStyle: "medium", timeStyle: "short" });
  const localeQuery = spanish ? { lang: readLocale } : {};
  const firstPage = { pathname: path, query: { view: "notifications", ...localeQuery } };
  const label = spanish ? { one: "notificación", many: "notificaciones" } : { one: "notification", many: "notifications" };

  return <div className="space-y-4">
    <Button asChild variant="ghost" size="sm">
      <Link href={portalHref(path, readLocale)}>{spanish ? "Volver a conversaciones" : "Back to conversations"}</Link>
    </Button>
    <WorkspacePanel title={notificationTitle[readLocale]} bodyClassName="px-5 py-4 sm:px-6"
      description={page.status === "ready" ? `${page.total} ${page.total === 1 ? label.one : label.many}` : undefined}>
      {page.status === "setup" ? <p className="text-sm text-muted-foreground">{spanish
        ? "Las notificaciones de mensajes estarán disponibles cuando se conecte Supabase."
        : "Message notifications become available when Supabase is connected."}</p>
        : page.status === "no_workspace" ? <p className="text-sm">Select an active workspace to view its message notifications.</p>
        : page.status === "invalid" ? <p className="text-sm">
          {spanish ? "Esta página de notificaciones no está disponible." : "This notification page is unavailable."}{" "}
          <Link href={firstPage} className="underline">{spanish ? "Volver a la primera página" : "Return to the first page"}</Link>.
        </p>
        : page.status === "error" ? <p role="alert" className="text-sm">{spanish
          ? "No se pudieron cargar las notificaciones. Actualiza la página e inténtalo de nuevo."
          : "Message notifications could not be loaded. Refresh to try again."}</p>
        : <>
          {page.items.length ? <ul aria-label={spanish ? "Notificaciones de mensajes recibidas" : "Received message notifications"} className="divide-y">
            {page.items.map((item) => (
              <li key={item.id} className="py-3 first:pt-0">
                <Link className="font-medium hover:underline" href={{
                  pathname: `${path}/${item.conversationId}`, query: localeQuery, hash: conversationMessageAnchor(item.messageId),
                }}>{item.subject}</Link>
                <p className="mt-1 text-sm text-muted-foreground">
                  {item.propertyName ? `${item.propertyName} · ` : null}
                  <time dateTime={item.createdAt}>{timeFormat.format(new Date(item.createdAt))}</time>
                </p>
              </li>
            ))}
          </ul> : <p className="text-sm text-muted-foreground">{spanish
            ? (page.afterId ? "No hay más notificaciones de mensajes." : "No hay notificaciones de mensajes.")
            : (page.afterId ? "No more message notifications." : "No message notifications.")}</p>}
          <QueuePagination path={path} view="notifications" afterId={page.afterId} nextId={page.nextId} locale={readLocale} />
        </>}
    </WorkspacePanel>
  </div>;
}
