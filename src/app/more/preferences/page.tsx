import Link from "next/link";
import { BellRing, CircleAlert } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { LivingShell } from "@/components/living/living-shell";
import { NotificationPreferencesForm } from "@/components/notifications/notification-preferences-form";
import { notificationPreferencesCopy } from "@/components/notifications/notification-preferences-copy";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SESSION_SETTINGS_PATH } from "@/lib/auth/session-settings-path";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getNotificationPreferencesWorkspace } from "@/lib/data/notification-preferences";
import { portalHref } from "@/lib/portal-href";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Preferences", "Preferencias");

export const dynamic = "force-dynamic";

export default async function NotificationPreferencesPage({ searchParams }: {
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [query, workspace] = await Promise.all([searchParams, getNotificationPreferencesWorkspace()]);
  const locale = authEntryLocale(query.lang);
  const copy = notificationPreferencesCopy[locale];
  const sessionHref = locale === "es-MX"
    ? `${SESSION_SETTINGS_PATH}?${new URLSearchParams({ returnTo: portalHref("/more/preferences", locale) })}`
    : `${SESSION_SETTINGS_PATH}?returnTo=/more/preferences`;

  return (
    <LivingShell maxWidth="max-w-5xl" locale={locale}>
      <div lang={locale} className="space-y-6">
        <PageHeader title={copy.residentPage} description={copy.residentDescription} />
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href={sessionHref}>{copy.sessions}</Link>
          </Button>
          <SignOutButton locale={locale} />
        </div>

        {workspace.mode === "setup" ? (
          <Alert variant="info">
            <BellRing aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.previewDetail}</AlertDescription>
          </Alert>
        ) : null}

        {workspace.mode === "error" || !workspace.profile ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.unavailable}</AlertTitle>
            <AlertDescription>{copy.refresh(workspace.requestId)}</AlertDescription>
          </Alert>
        ) : (
          <NotificationPreferencesForm
            audience="resident"
            profile={workspace.profile}
            initialChannels={workspace.channels}
            deliverySummary={workspace.deliverySummary}
            recentDeliveries={workspace.recentDeliveries}
            disabled={workspace.mode !== "ready"}
            locale={locale}
          />
        )}
      </div>
    </LivingShell>
  );
}
