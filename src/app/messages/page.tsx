import { CircleAlert, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { LivingShell } from "@/components/living/living-shell";
import { PropertyContactCard } from "@/components/living/property-contact";
import { ConversationNotifications, MessageNotificationsLink } from "@/components/messaging/conversation-notifications";
import { ConversationList } from "@/components/messaging/conversation-list";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getResidentLivingCommunityPresentations } from "@/lib/data/living-community";
import { getConversationWorkspace } from "@/lib/data/messaging";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Messages", "Mensajes");

export const dynamic = "force-dynamic";

export default async function ResidentMessagesPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const locale = authEntryLocale(query.lang);
  const spanish = locale === "es-MX";
  const workspace = query.view === "notifications" ? null : await getConversationWorkspace();
  // An empty inbox is a dead end unless it says how else to reach the team.
  const contacts = workspace?.mode === "ready" && !workspace.items.length
    ? [...new Map((await getResidentLivingCommunityPresentations()).items.map((item) => [item.subdomain, item])).values()]
    : null;

  return (
    <LivingShell locale={locale} maxWidth="max-w-3xl">
      <div lang={locale} className="space-y-6">
        <PageHeader
          title={spanish ? "Mensajes" : "Messages"}
          description={spanish
            ? "Consulta las conversaciones con el equipo que administra tu vivienda."
            : "Keep conversations with your property team tied to your active home and resident record."}
        />

        {workspace ? <>
          <MessageNotificationsLink audience="resident" locale={locale} />
          {workspace.mode === "setup" ? (
            <Alert variant="info">
              <ShieldCheck aria-hidden="true" className="h-5 w-5" />
              <AlertTitle>{spanish ? "Vista previa de mensajes" : "Messages preview"}</AlertTitle>
              <AlertDescription>{spanish
                ? "Esta es una muestra de las conversaciones. Los mensajes estarán disponibles cuando se conecte Supabase."
                : "This sample shows the conversation experience until Supabase is connected."}</AlertDescription>
            </Alert>
          ) : null}
          {workspace.mode === "error" ? (
            <Alert variant="destructive">
              <CircleAlert aria-hidden="true" className="h-5 w-5" />
              <AlertTitle>{spanish ? "Mensajes no disponibles" : "Messages unavailable"}</AlertTitle>
              <AlertDescription>{spanish ? "Actualiza la página e inténtalo de nuevo. Solicitud" : "Refresh and try again. Request"} {workspace.requestId}.</AlertDescription>
            </Alert>
          ) : null}

          <ConversationList items={workspace.items} routeBase="/messages" presentation="living" readLocale={locale} />
          {contacts ? (contacts.length
            ? contacts.map((contact) => <PropertyContactCard key={contact.subdomain} id={`property-contact-${contact.subdomain}`} contact={contact} locale={locale} />)
            : <PropertyContactCard locale={locale} />) : null}
        </> : <ConversationNotifications audience="resident" after={query.after} locale={locale} />}
      </div>
    </LivingShell>
  );
}
