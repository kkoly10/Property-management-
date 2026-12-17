"use client";

import { useActionState, useEffect, useRef } from "react";
import { Building2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { initialActionState } from "@/lib/actions/state";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { selectRentalWorkspaceAction } from "./actions";

export function RentalWorkspaceChooser({ workspaces, locale, reloadHref }: {
  workspaces: { organizationId: string; displayName: string }[];
  locale: AuthEntryLocale;
  reloadHref: string;
}) {
  const copy = WORKSPACE_SETUP_COPY[locale];
  const [state, action, pending] = useActionState(selectRentalWorkspaceAction, initialActionState);
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "error") feedback.current?.focus();
  }, [state]);

  return <form action={action} className="grid gap-3">
    <input type="hidden" name="lang" value={locale} />
    {state.status === "error" ? <Alert variant="destructive" ref={feedback} tabIndex={-1}>
      <AlertTitle>{state.message}</AlertTitle>
      <AlertDescription>
        <a href={reloadHref} className="font-semibold underline">{copy.reloadRentalWorkspaces}</a>
      </AlertDescription>
    </Alert> : null}
    {workspaces.map((workspace) => (
      <Button key={workspace.organizationId} type="submit" name="organizationId" value={workspace.organizationId}
        disabled={pending} variant="outline" className="h-auto justify-start gap-3 px-4 py-4 text-left">
        <Building2 aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
        <span className="min-w-0">
          <span className="block truncate font-semibold">{workspace.displayName}</span>
          <span className="mt-1 block text-xs font-normal text-muted-foreground">{copy.rentalWorkspace}</span>
        </span>
      </Button>
    ))}
  </form>;
}
