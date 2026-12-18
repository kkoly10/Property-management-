import Link from "next/link";
import { ArrowLeft, BellRing, CircleAlert } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { NotificationPreferencesForm } from "@/components/notifications/notification-preferences-form";
import { notificationPreferencesCopy } from "@/components/notifications/notification-preferences-copy";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SESSION_SETTINGS_PATH } from "@/lib/auth/session-settings-path";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getNotificationPreferencesWorkspace } from "@/lib/data/notification-preferences";
import { portalHref } from "@/lib/portal-href";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Preferences", "Preferencias");

export const dynamic = "force-dynamic";

/**
 * The owner route keeps the owner.crecyos.com origin used by owner-mail links and unsubscribe
 * headers. The record itself remains the same user-bound notification preference record edited by
 * the resident and operator surfaces.
 */
export default async function OwnerNotificationPreferencesPage({ searchParams }: {
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [query, workspace] = await Promise.all([searchParams, getNotificationPreferencesWorkspace()]);
  const locale = authEntryLocale(query.lang);
  const copy = notificationPreferencesCopy[locale];
  const sessionHref = locale === "es-MX"
    ? `${SESSION_SETTINGS_PATH}?${new URLSearchParams({ returnTo: portalHref("/owner/preferences", locale) })}`
    : `${SESSION_SETTINGS_PATH}?returnTo=/owner/preferences`;

  return (
    <OwnerShell chromeTitle={copy.ownerTitle} chromeDescription={copy.ownerSection} chromeLocale={locale}>
      <div lang={locale} className="space-y-7">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={portalHref("/owner", locale)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.ownerOverview}</Link>
        </Button>

        <PageHeader
          context={copy.ownerContext}
          title={copy.ownerPage}
          description={copy.ownerDescription}
          meta={copy.ownerMeta}
        />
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
            audience="owner"
            profile={workspace.profile}
            initialChannels={workspace.channels}
            deliverySummary={workspace.deliverySummary}
            recentDeliveries={workspace.recentDeliveries}
            disabled={workspace.mode !== "ready"}
            presentation="owner"
            locale={locale}
          />
        )}
      </div>
    </OwnerShell>
  );
}
