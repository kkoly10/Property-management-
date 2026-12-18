"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ExternalLink, LoaderCircle, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { PaymentConnectionItem } from "@/lib/data/payment-connections";
import { paymentSetupHref } from "@/lib/organization/payment-setup";
import { PAYMENT_SETTINGS_COPY } from "./payment-settings-copy";

const statusPresentation = {
  not_connected: { label: "notConnected", variant: "neutral", description: "notConnectedHelp" },
  pending: { label: "pending", variant: "warning", description: "pendingHelp" },
  requirements_due: { label: "requirementsDue", variant: "warning", description: "requirementsDueHelp" },
  enabled: { label: "enabled", variant: "success", description: "enabledHelp" },
  restricted: { label: "restricted", variant: "warning", description: "restrictedHelp" },
  disabled: { label: "disabled", variant: "neutral", description: "disabledHelp" },
} as const;

type GuidedPaymentConnection = {
  organizationId: string;
  operatingEntityId: string;
  locale: AuthEntryLocale;
  expectedActorId: string | null;
  stripeReturn?: "return" | "refresh";
};

type RequirementGroup = keyof (typeof PAYMENT_SETTINGS_COPY)["en-US"]["requirementGroups"];

// Stripe reports requirements as field paths ("tos_acceptance.date", "person_1Ab.dob.day").
// Landlords finish them in Stripe's own form, so show the step each path belongs to.
function requirementGroup(value: string): RequirementGroup {
  const [head] = value.split(".");
  if (head === "tos_acceptance") return "terms";
  if (head === "external_account") return "bankAccount";
  if (head === "business_profile" || head === "business_type") return "businessProfile";
  if (head === "company") return "company";
  if (head === "individual" || head === "representative" || head.startsWith("person_")) return "identity";
  if (head === "owners" || head === "directors" || head === "executives") return "owners";
  if (head === "settings") return "settings";
  return "other";
}

export function requirementSteps(values: string[]): RequirementGroup[] {
  return [...new Set(values.map(requirementGroup))];
}

export function PaymentConnectionPanel({ items, authenticatorLevel, setupMode = false, guided }: {
  items: PaymentConnectionItem[];
  authenticatorLevel: "aal1" | "aal2";
  setupMode?: boolean;
  guided?: GuidedPaymentConnection;
}) {
  const router = useRouter();
  const [selectedEntityId, setSelectedEntityId] = useState(items[0]?.operatingEntityId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshConfirmed, setRefreshConfirmed] = useState(false);
  const requestKey = useRef(crypto.randomUUID());
  const locale = guided?.locale ?? "en-US";
  const copy = PAYMENT_SETTINGS_COPY[locale];
  const item = guided
    ? items.find(({ organizationId, operatingEntityId }) => organizationId === guided.organizationId && operatingEntityId === guided.operatingEntityId)
    : items.find(({ operatingEntityId }) => operatingEntityId === selectedEntityId) ?? items[0];

  if (!item) return <p className="rounded-lg bg-muted p-4 text-sm text-muted-foreground">{guided ? copy.scopeUnavailable : copy.noEntity}</p>;

  const presentation = guided && item.status === "enabled" && (!item.chargesEnabled || !item.payoutsEnabled)
    ? { label: "reviewEligibility", variant: "warning", description: "reviewEligibilityHelp" } as const
    : statusPresentation[item.status];
  const requirements = requirementSteps([...item.requirements.pastDue, ...item.requirements.currentlyDue]);
  const actionLabel = item.status === "not_connected" ? copy.connect : item.status === "enabled" ? copy.review : copy.continue;
  const canUseStripe = !guided || Boolean(guided.expectedActorId);
  const canRefresh = canUseStripe && !setupMode && authenticatorLevel === "aal2" && Boolean(item.providerConnectionId) && item.status !== "disabled";
  const mfaHref = guided ? `/settings/security/mfa?${new URLSearchParams({ returnTo: paymentSetupHref(guided, locale, guided.stripeReturn) })}`
    : "/settings/security/mfa?returnTo=%2Fsettings%2Fpayments";

  async function startOnboarding() {
    if (!item || !canUseStripe || setupMode || authenticatorLevel !== "aal2") return;
    if (item.status === "enabled") {
      window.open("https://dashboard.stripe.com/", "_blank", "noopener,noreferrer");
      return;
    }
    setSubmitting(true);
    setError(null);
    setRefreshConfirmed(false);
    let retainRequestKey = Boolean(guided);
    try {
      const currentUrl = new URL(window.location.href);
      currentUrl.search = "";
      const providerDestination = (state: "return" | "refresh") => guided
        ? new URL(paymentSetupHref(guided, locale, state), currentUrl.origin).href : `${currentUrl.toString()}?stripe=${state}`;
      const response = await fetch("/api/v1/payment-connections/stripe/onboarding-link", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": requestKey.current },
        body: JSON.stringify({
          organizationId: item.organizationId,
          operatingEntityId: item.operatingEntityId,
          returnUrl: providerDestination("return"),
          refreshUrl: providerDestination("refresh"),
          ...(guided?.expectedActorId ? { expectedActorId: guided.expectedActorId } : {}),
        }),
      });
      const body = await response.json() as { url?: string; error?: string; code?: string };
      if (!response.ok && response.status < 500 && body.code !== "COMMAND_IN_PROGRESS") retainRequestKey = false;
      if (!response.ok || !body.url) throw new Error(body.code === "PAYMENT_SETUP_CHANGED" ? copy.changed : body.error ?? copy.unableToOpen);
      window.location.assign(body.url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.unableToOpen);
      if (!retainRequestKey) requestKey.current = crypto.randomUUID();
      setSubmitting(false);
    }
  }

  async function refreshStatus() {
    if (!item || !canRefresh) return;
    setRefreshing(true);
    setError(null);
    setRefreshConfirmed(false);
    try {
      const response = await fetch("/api/v1/payment-connections/stripe/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId: item.organizationId, operatingEntityId: item.operatingEntityId,
          ...(guided?.expectedActorId ? { expectedActorId: guided.expectedActorId } : {}) }),
      });
      const body = await response.json() as { providerConnectionId?: string; error?: string; code?: string };
      if (!response.ok || body.providerConnectionId !== item.providerConnectionId) {
        throw new Error(body.code === "PAYMENT_SETUP_CHANGED" ? copy.changed : body.error ?? copy.unableToRefresh);
      }
      setRefreshConfirmed(true);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.unableToRefresh);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="space-y-5">
      {!guided && items.length > 1 ? (
        <label className="block max-w-sm text-sm font-medium">
          Operating entity
          <NativeSelect className="mt-2" value={item.operatingEntityId} disabled={submitting || refreshing} onChange={(event) => { setSelectedEntityId(event.target.value); setError(null); setRefreshConfirmed(false); requestKey.current = crypto.randomUUID(); }}>
            {items.map((option) => <option key={option.operatingEntityId} value={option.operatingEntityId}>{option.entityDisplayName} · {option.countryCode}</option>)}
          </NativeSelect>
        </label>
      ) : null}

      <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">{item.entityDisplayName}</p>
            <Badge variant={presentation.variant}>{copy[presentation.label]}</Badge>
          </div>
          <p className="mt-1 text-sm leading-5 text-muted-foreground">{item.countryCode} · {item.providerAccountReference ?? copy.noAccount}</p>
          <p className="mt-3 text-sm leading-5 text-muted-foreground">{copy[presentation.description]}</p>
        </div>
        {canUseStripe ? <div className="flex flex-col gap-2">
          {setupMode ? <Button className="w-full sm:w-auto" disabled>{copy.connect} <ExternalLink aria-hidden="true" className="h-4 w-4" /></Button>
            : authenticatorLevel !== "aal2" ? <Button asChild className="w-full sm:w-auto"><Link href={mfaHref}><ShieldCheck aria-hidden="true" className="h-4 w-4" />{copy.verify}</Link></Button>
            : <Button className="w-full sm:w-auto" onClick={startOnboarding} disabled={submitting || refreshing}>{submitting ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <ExternalLink aria-hidden="true" className="h-4 w-4" />}{submitting ? copy.opening : actionLabel}</Button>}
          {canRefresh ? <Button type="button" variant="outline" onClick={refreshStatus} disabled={submitting || refreshing}>
            {refreshing ? copy.refreshing : copy.refresh}
          </Button> : null}
        </div> : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border bg-muted/40 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{copy.charges}</p><p className="mt-1 font-semibold">{item.chargesEnabled ? copy.enabled : copy.notEnabled}</p></div>
        <div className="rounded-lg border bg-muted/40 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{copy.payouts}</p><p className="mt-1 font-semibold">{item.payoutsEnabled ? copy.enabled : copy.notEnabled}</p></div>
      </div>

      {requirements.length > 0 ? <div className="rounded-lg border border-[#fedf89] bg-[#fffaeb] p-4"><p className="text-sm font-semibold text-warning">{copy.requirements}</p><ul className="mt-2 space-y-1 text-sm text-muted-foreground">{requirements.map((requirement) => <li key={requirement}>• {copy.requirementGroups[requirement]}</li>)}</ul></div> : null}
      {item.requirements.pendingVerification.length > 0 ? <p className="rounded-lg bg-muted p-4 text-sm text-muted-foreground">{copy.verifying(item.requirements.pendingVerification.length)}</p> : null}
      {refreshConfirmed ? <p role="status" className="text-sm text-muted-foreground">{copy.refreshed}</p> : null}
      {error ? <Alert variant="destructive"><AlertTitle>{copy.connectionUnavailable}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {setupMode ? <p className="rounded-lg bg-muted p-4 text-sm text-muted-foreground">Add Supabase and Stripe sandbox credentials to enable the live connection command.</p> : null}
    </div>
  );
}
