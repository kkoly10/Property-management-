"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useState } from "react";
import { BellRing, CheckCircle2, FileLock2, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import { NOTIFICATION_PREFERENCE_PATH } from "@/lib/notifications/preference-routes";
import type { LinkAudience } from "@/lib/runtime/host";
import type {
  NotificationDeliverySummary,
  NotificationPreferenceProfile,
  RecentNotificationDelivery,
} from "@/lib/data/notification-preferences";
import {
  notificationCategories,
  notificationChannels,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationChannelMatrix,
} from "@/lib/validation/notification-preferences";
import { cn } from "@/lib/utils";
import {
  notificationCategoryLabels,
  notificationChannelLabels,
  notificationPreferencesCopy,
  spanishDeliveryStatuses,
  spanishPreferenceErrors,
} from "./notification-preferences-copy";
import { PhoneNumberControl } from "./phone-number-control";
import { PushDeviceSwitch } from "./push-device-switch";

/**
 * The five categories are `private.notification_template_category`'s five non-NULL values, taken from
 * `notificationCategories` rather than restated. That is what keeps access mail unsuppressible: the
 * function returns NULL for invitations, so no toggle for them can exist here to begin with.
 *
 * Wording and presentation may vary by audience, but the record behind them does not:
 * `public.notification_preferences` is keyed by `(user_id, category, channel)`, so an operator who is
 * also an owner is editing one set of preferences through two doors, and both doors must name the same
 * thing recognizably.
 */
const summaryKeys = ["queued", "processing", "sent", "failed", "deadLetter"] as const;

function PreferenceSection({ presentation, children }: { presentation: "default" | "owner"; children: ReactNode }) {
  if (presentation === "owner") {
    return (
      <section className="grid lg:grid-cols-[minmax(220px,.45fr)_minmax(0,1fr)] [&>[data-slot=card-content]]:pt-6 [&>[data-slot=card-header]]:border-b lg:[&>[data-slot=card-header]]:border-r lg:[&>[data-slot=card-header]]:border-b-0">
        {children}
      </section>
    );
  }
  return <Card>{children}</Card>;
}

type NotificationPreferencesFormProps = Parameters<typeof NotificationPreferencesFormInner>[0];

/**
 * Keyed by the preferences version: turning push on for a device or removing a number changes the
 * saved boxes on the server, and a remount is what puts the new boxes on screen instead of stale ones.
 */
export function NotificationPreferencesForm(props: NotificationPreferencesFormProps) {
  return <NotificationPreferencesFormInner key={props.profile.version} {...props} />;
}

function NotificationPreferencesFormInner({
  audience,
  profile,
  initialChannels,
  deliverySummary,
  recentDeliveries,
  disabled,
  presentation = "default",
  locale = "en-US",
  privacyReturnTo,
}: {
  /** Which surface is rendering this. Changes the wording and return path, never the record. */
  audience: LinkAudience;
  profile: NotificationPreferenceProfile;
  initialChannels: NotificationChannelMatrix;
  deliverySummary: NotificationDeliverySummary;
  recentDeliveries: RecentNotificationDelivery[];
  disabled: boolean;
  presentation?: "default" | "owner";
  locale?: AuthEntryLocale;
  privacyReturnTo?: string;
}) {
  const router = useRouter();
  const copy = notificationPreferencesCopy[locale];
  const labels = notificationCategoryLabels[locale][audience];
  const channelLabels = notificationChannelLabels[locale];
  const preferencePath = NOTIFICATION_PREFERENCE_PATH[audience];
  const privacyHref = privacyReturnTo || locale === "es-MX"
    ? `/settings/privacy?${new URLSearchParams({ returnTo: privacyReturnTo ?? portalHref(preferencePath, locale) })}`
    : `/settings/privacy?returnTo=${preferencePath}`;
  const [channels, setChannels] = useState(initialChannels);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [success, setSuccess] = useState<string>();

  function toggle(channel: NotificationChannel, category: NotificationCategory) {
    setChannels((current) => ({
      ...current,
      [channel]: { ...current[channel], [category]: !current[channel][category] },
    }));
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabled) return;
    setBusy(true);
    setError(undefined);
    setSuccess(undefined);
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/v1/notification-preferences", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          locale: form.get("locale"),
          reduceMotion: form.get("reduceMotion") === "on",
          highContrast: form.get("highContrast") === "on",
          textScale: form.get("textScale"),
          channels,
          expectedVersion: profile.version,
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        const code = result?.code;
        const localizedError = typeof code === "string" && Object.hasOwn(spanishPreferenceErrors, code)
          ? spanishPreferenceErrors[code] : copy.saveFailed;
        const message = locale === "es-MX"
          ? localizedError
          : typeof result?.error === "string" ? result.error : copy.saveFailed;
        setError(message);
        return;
      }
      setSuccess(copy.saved);
      router.refresh();
    } catch {
      setError(copy.saveFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form lang={locale} className="space-y-6" onSubmit={save}>
      <div className={cn(presentation === "owner" && "divide-y overflow-hidden border-y bg-card sm:rounded-xl sm:border")}>
      <PreferenceSection presentation={presentation}>
        <CardHeader>
          <CardTitle>{copy.notifications}</CardTitle>
          <CardDescription>
            {copy.notificationsDetail}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <PushDeviceSwitch locale={locale} disabled={disabled} />
          <PhoneNumberControl locale={locale} disabled={disabled} />
          {/*
            Below md the matrix is a list of per-category groups, not the table.
            Measured: the table needs ~678px to show every channel column, so inside a card at a 390px
            viewport the scroll container was 300px wide against 640px of content — 0 of 20 checkboxes
            and 4 of 5 column headers were off-screen, with no affordance saying it scrolled. The page's
            primary control read as simply missing. Doc 15 §7 sanctions "prioritized cards or
            horizontal-scroll tables on mobile; critical actions remain reachable" — the table only
            satisfies that from md up, which is where it is shown. Exactly one of the two renders at any
            width, and `display:none` keeps the hidden one out of the tab order and the a11y tree.
          */}
          <div className="space-y-3 md:hidden">
            {notificationCategories.map((category) => (
              <fieldset key={category} className={cn("border p-4", presentation === "owner" ? "border-x-0 border-b-0 first:border-t-0" : "rounded-xl")}>
                <legend className="px-1 text-sm font-medium">{labels[category]}</legend>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {notificationChannels.map((channel) => {
                    const unavailable = (channel === "sms" || channel === "whatsapp") && !profile.hasPhone;
                    return (
                      <label
                        key={channel}
                        className={cn("flex items-center gap-2.5 border p-3 text-sm", presentation !== "owner" && "rounded-lg", unavailable && "opacity-60")}
                      >
                        <input
                          type="checkbox"
                          checked={channels[channel][category]}
                          disabled={disabled || busy || unavailable}
                          onChange={() => toggle(channel, category)}
                          className="h-4 w-4 rounded border-input accent-primary"
                        />
                        {channelLabels[channel]}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ))}
          </div>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[640px] border-separate border-spacing-0 text-sm">
              <thead>
                <tr>
                  <th className="border-b py-3 pr-4 text-left font-medium text-muted-foreground">{copy.updateType}</th>
                  {notificationChannels.map((channel) => (
                    <th key={channel} className="border-b px-3 py-3 text-center font-medium text-muted-foreground">
                      {channelLabels[channel]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {notificationCategories.map((category) => (
                  <tr key={category}>
                    <th className="border-b py-4 pr-4 text-left font-medium">{labels[category]}</th>
                    {notificationChannels.map((channel) => {
                      const phoneChannel = channel === "sms" || channel === "whatsapp";
                      const unavailable = phoneChannel && !profile.hasPhone;
                      return (
                        <td key={channel} className="border-b px-3 py-4 text-center">
                          <input
                            type="checkbox"
                            aria-label={copy.via(labels[category], channelLabels[channel])}
                            checked={channels[channel][category]}
                            disabled={disabled || busy || unavailable}
                            onChange={() => toggle(channel, category)}
                            className="h-4 w-4 rounded border-input accent-primary"
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!profile.hasPhone ? (
            <Alert variant="info">
              <BellRing className="h-5 w-5" />
              <AlertDescription>{copy.phone}</AlertDescription>
            </Alert>
          ) : null}
          <p className="text-xs leading-5 text-muted-foreground">
            {copy.availability}
          </p>
        </CardContent>
      </PreferenceSection>

      <PreferenceSection presentation={presentation}>
        <CardHeader>
          <CardTitle>{copy.accessibility}</CardTitle>
          <CardDescription>{copy.accessibilityDetail}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="preference-locale">{copy.region}</Label>
              <NativeSelect id="preference-locale" name="locale" defaultValue={profile.locale} disabled={disabled || busy}>
                <option value="en-US" lang="en-US">English (United States)</option>
                <option value="es-MX" lang="es-MX">Español (México)</option>
                <option value="en-CA" lang="en-CA">English (Canada)</option>
                <option value="fr-CA" lang="fr-CA">Français (Canada)</option>
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="preference-text-scale">{copy.textSize}</Label>
              <NativeSelect id="preference-text-scale" name="textScale" defaultValue={profile.textScale} disabled={disabled || busy}>
                <option value="standard">{copy.standard}</option>
                <option value="large">{copy.large}</option>
              </NativeSelect>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={cn("flex items-start gap-3 border p-4", presentation !== "owner" && "rounded-xl")}>
              <input type="checkbox" name="reduceMotion" defaultChecked={profile.reduceMotion} disabled={disabled || busy} className="mt-0.5 h-4 w-4 rounded border-input accent-primary" />
              <span><span className="block text-sm font-medium">{copy.reduceMotion}</span><span className="mt-1 block text-xs leading-5 text-muted-foreground">{copy.reduceMotionDetail}</span></span>
            </label>
            <label className={cn("flex items-start gap-3 border p-4", presentation !== "owner" && "rounded-xl")}>
              <input type="checkbox" name="highContrast" defaultChecked={profile.highContrast} disabled={disabled || busy} className="mt-0.5 h-4 w-4 rounded border-input accent-primary" />
              <span><span className="block text-sm font-medium">{copy.higherContrast}</span><span className="mt-1 block text-xs leading-5 text-muted-foreground">{copy.higherContrastDetail}</span></span>
            </label>
          </div>
        </CardContent>
      </PreferenceSection>

      <PreferenceSection presentation={presentation}>
        <CardHeader>
          <CardTitle>{copy.marketing}</CardTitle>
          <CardDescription>{copy.marketingDetail}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className={cn("flex flex-wrap items-center justify-between gap-4 border bg-muted/30 p-4", presentation !== "owner" && "rounded-xl")}>
            <div><p className="text-sm font-medium">{copy.emailMarketing}</p><p className="mt-1 text-xs text-muted-foreground">{copy.emailMarketingDetail}</p></div>
            <Badge variant="neutral">{copy.off}</Badge>
          </div>
        </CardContent>
      </PreferenceSection>

      {/* Queue counters, template codes and retry counts are support diagnostics. A resident on a phone
          cannot act on them, so the resident surface leaves them out; the record is unchanged. */}
      {audience === "resident" ? null : (
      <PreferenceSection presentation={presentation}>
        <CardHeader>
          <CardTitle>{copy.diagnostics}</CardTitle>
          <CardDescription>{copy.diagnosticsDetail}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className={cn("grid grid-cols-2 sm:grid-cols-5", presentation === "owner" ? "overflow-hidden border" : "gap-3")}>
            {summaryKeys.map((key) => (
              <div key={key} className={cn("bg-muted/20 p-3", presentation === "owner" ? "border-r border-b last:border-r-0 sm:border-b-0" : "rounded-xl border")}>
                <p className="font-mono text-xl font-semibold">{deliverySummary[key]}</p>
                <p className="mt-1 text-xs text-muted-foreground">{copy[key]}</p>
              </div>
            ))}
          </div>
          {recentDeliveries.length ? (
            <div className={cn("divide-y border", presentation !== "owner" && "rounded-xl")}>
              {recentDeliveries.map((item) => {
                const status = item.latestDeliveryStatus ?? item.status;
                const statusLabel = locale === "es-MX" && Object.hasOwn(spanishDeliveryStatuses, status)
                  ? spanishDeliveryStatuses[status] : item.latestDeliveryStatus ?? item.status.replaceAll("_", " ");
                const date = new Date(item.createdAt).toLocaleString(locale === "es-MX" ? locale : undefined);
                return (
                  <div key={item.notificationJobId} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p lang="en-US" className="text-sm font-medium">{item.templateCode.replaceAll("_", " ")}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {date} · {locale === "es-MX" ? channelLabels[item.channel] : item.channel} · {copy.attempts(item.attempts)}
                      </p>
                    </div>
                    <Badge variant={item.status === "sent" ? "success" : item.status === "failed" || item.status === "dead_letter" ? "warning" : "info"}>
                      {statusLabel}
                    </Badge>
                  </div>
                );
              })}
            </div>
          ) : <p className={cn("border bg-muted/20 p-6 text-center text-sm text-muted-foreground", presentation !== "owner" && "rounded-xl")}>{copy.noActivity}</p>}
        </CardContent>
      </PreferenceSection>
      )}
      </div>

      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      {success ? <Alert variant="info"><CheckCircle2 className="h-5 w-5" /><AlertDescription>{success}</AlertDescription></Alert> : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
        <Button type="submit" className="w-full sm:w-auto" disabled={disabled || busy}>
          {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />}
          {busy ? copy.saving : copy.save}
        </Button>
        <Button variant="ghost" asChild className="w-full sm:w-auto"><Link href={privacyHref}><FileLock2 className="h-4 w-4" />{copy.privacy}</Link></Button>
      </div>
    </form>
  );
}
