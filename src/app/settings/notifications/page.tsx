import Link from "next/link";
import { ArrowLeft, BellRing, CircleAlert } from "lucide-react";
import { NotificationPreferencesForm } from "@/components/notifications/notification-preferences-form";
import { notificationPreferencesCopy } from "@/components/notifications/notification-preferences-copy";
import { Wordmark } from "@/components/brand/wordmark";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { getNotificationPreferencesWorkspace } from "@/lib/data/notification-preferences";
import { operatorNotificationPreferencesHref } from "@/lib/notifications/preference-routes";
import { portalHref } from "@/lib/portal-href";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

const pageCopy = {
  "en-US": {
    back: "Back",
    section: "Notifications",
    title: "How Crecy reaches you",
    description: "Choose the channels for your own operational updates. Your personal preferences follow your account across all your workspaces. Residents and owners manage their own preferences.",
  },
  "es-MX": {
    back: "Volver",
    section: "Notificaciones",
    title: "Cómo recibir avisos de Crecy",
    description: "Elige cómo recibir tus avisos operativos. Tus preferencias personales se aplican en todos tus espacios de trabajo. Los residentes y propietarios administran sus propias preferencias.",
  },
};

/**
 * Operator notification preferences.
 *
 * Same workspace fetcher, same command, same record as the resident page: `notification_preferences`
 * is keyed by `(user_id, category, channel)` with no organization or audience column, and the RPCs
 * resolve the actor from `auth.uid()` alone. There is nothing operator-specific to model — the gap was
 * only ever that operators had no door onto their own preferences.
 */
export const metadata: Metadata = { title: "Notifications" };

export default async function OperatorNotificationSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[]; lang?: string | string[] }>;
}) {
  const [query, workspace] = await Promise.all([searchParams, getNotificationPreferencesWorkspace()]);
  const locale = authEntryLocale(query.lang);
  const text = pageCopy[locale];
  const copy = notificationPreferencesCopy[locale];
  const destination = safeRedirectPath(typeof query.returnTo === "string" ? query.returnTo : undefined, "");
  const returnTo = destination || portalHref("/app", locale);
  const privacyReturnTo = destination || locale === "es-MX"
    ? operatorNotificationPreferencesHref(locale, destination) : undefined;
  return (
    <div lang={locale} className="min-h-screen bg-[#f6f8fb]">
      <header className="border-b bg-white">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-5">
          <Wordmark />
          <Button variant="ghost" size="sm" asChild><Link href={returnTo}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{text.back}</Link></Button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-6 p-5 sm:py-8">
        <div>
          <p className="flex items-center gap-2 text-sm font-semibold text-primary"><BellRing aria-hidden="true" className="h-4 w-4" />{text.section}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">{text.title}</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">{text.description}</p>
        </div>
        {workspace.mode === "setup" ? (
          <Alert variant="info"><BellRing aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.preview}</AlertTitle><AlertDescription>{copy.previewDetail}</AlertDescription></Alert>
        ) : null}
        {workspace.mode === "error" || !workspace.profile ? (
          <Alert variant="destructive"><CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.unavailable}</AlertTitle><AlertDescription>{copy.refresh(workspace.requestId)}</AlertDescription></Alert>
        ) : (
          <NotificationPreferencesForm
            audience="operator"
            profile={workspace.profile}
            initialChannels={workspace.channels}
            deliverySummary={workspace.deliverySummary}
            recentDeliveries={workspace.recentDeliveries}
            disabled={workspace.mode !== "ready"}
            locale={locale}
            privacyReturnTo={privacyReturnTo}
          />
        )}
      </main>
    </div>
  );
}
