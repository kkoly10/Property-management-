"use client";

import { useActionState, useEffect, useRef } from "react";
import Link from "next/link";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { initialActionState } from "@/lib/actions/state";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { resumeClaimedOrganizationAction } from "./actions";
import { CLAIMED_ORGANIZATION_COPY, claimedWorkspacePath } from "./claimed-organization-copy";

export function ClaimedOrganizationForm({ intentId, locale }: { intentId: string; locale: AuthEntryLocale }) {
  const [state, action] = useActionState(resumeClaimedOrganizationAction, initialActionState);
  const feedback = useRef<HTMLDivElement>(null);
  const copy = WORKSPACE_SETUP_COPY[locale];
  useEffect(() => {
    if (state.status === "error") feedback.current?.focus();
  }, [state]);

  return <form action={action} className="space-y-3">
    <input type="hidden" name="intent" value={intentId} />
    <input type="hidden" name="lang" value={locale} />
    {state.status === "error" ? <Alert variant="destructive" ref={feedback} tabIndex={-1}>
      <AlertDescription>{state.message}{" "}
        <Link href={claimedWorkspacePath(locale)} className="font-semibold underline">{copy.openWorkspaces}</Link>
      </AlertDescription>
    </Alert> : null}
    <SubmitButton pendingLabel={copy.pending}>{CLAIMED_ORGANIZATION_COPY[locale].continue}</SubmitButton>
  </form>;
}
