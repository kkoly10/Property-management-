import { UsersRound } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Wordmark } from "@/components/brand/wordmark";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { StaffInvitationAcceptance } from "@/app/settings/team/accept/staff-invitation-acceptance";
import { staffInvitationCopy } from "./staff-invitation-copy";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Join a team" };

export default async function StaffInvitationPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; lang?: string | string[] }>;
}) {
  const { token, lang } = await searchParams;
  const locale = authEntryLocale(lang);
  const copy = staffInvitationCopy[locale];
  /*
   * Without a configured backend this page used to crash with a 500 before it rendered a single
   * element — which made it, together with the other invitation screen, one of only two surfaces in
   * the product with no mobile evidence at all. It is also the first screen an invited person ever
   * sees, opened from an email, almost always on a phone.
   *
   * It renders an unavailable state, NOT a preview of acceptance. Every other surface falls back to
   * sample data in this mode; an invitation screen must not, because a mocked acceptance control is
   * an activation affordance with no invitation behind it. Nothing below offers an action.
   */
  if (!getPublicSupabaseConfig()) {
    return (
      <main lang={locale} className="min-h-screen bg-[#f6f8fb] gutter-5 py-5 lg:py-10">
        <div className="mx-auto max-w-xl space-y-8">
          <Wordmark />
          <Card>
            <CardHeader>
              <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"><UsersRound className="h-6 w-6" /></span>
              <CardTitle>{copy.unavailableTitle}</CardTitle>
              <CardDescription>{copy.unavailableDetail}</CardDescription>
            </CardHeader>
          </Card>
        </div>
      </main>
    );
  }

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  return (
    <main lang={locale} className="min-h-screen bg-[#f6f8fb] gutter-5 py-5 lg:py-10">
      <div className="mx-auto max-w-xl space-y-8">
        <Wordmark />
        <Card>
          <CardHeader>
            <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-secondary text-secondary-foreground"><UsersRound className="h-6 w-6" /></span>
            <CardTitle>{copy.title}</CardTitle>
            <CardDescription>{copy.description}</CardDescription>
          </CardHeader>
          <CardContent><StaffInvitationAcceptance token={token ?? null} signedIn={Boolean(auth.user)} locale={locale} /></CardContent>
        </Card>
      </div>
    </main>
  );
}
