import Link from "next/link";
import { FinalStatementView } from "@/components/finance/final-statement-view";
import { LivingShell } from "@/components/living/living-shell";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { myMoveOutsSchema } from "@/lib/validation/move-out";
import { localizedTitle } from "@/lib/page-title";
import { ForwardingAddressForm } from "./forwarding-address-form";
import { homeLabel } from "@/lib/format/home-label";
import { moveOutCopy } from "./move-out-copy";

export const generateMetadata = localizedTitle("Moving out", "Mudanza");
export const dynamic = "force-dynamic";

export default async function ResidentMoveOutPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const locale = authEntryLocale((await searchParams).lang);
  const copy = moveOutCopy[locale];
  const date = (value: string) => {
    const parsed = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
    return Number.isFinite(parsed.getTime())
      ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: value.length === 10 ? "UTC" : undefined }).format(parsed) : value;
  };
  const header = <header className="space-y-2">
    <Link href={portalHref("/home", locale)} className="text-sm font-medium underline-offset-4 hover:underline">{copy.home}</Link>
    <h1 className="text-3xl font-semibold tracking-tight">{copy.title}</h1>
    <p className="text-muted-foreground">{copy.intro}</p>
  </header>;

  if (!getPublicSupabaseConfig()) {
    return <LivingShell maxWidth="max-w-3xl" locale={locale}><div lang={locale} className="space-y-5">{header}<p>{copy.preview}</p></div></LivingShell>;
  }
  const { data, error } = await (await createClient()).rpc("get_my_move_outs");
  const items = myMoveOutsSchema.safeParse(data);

  return <LivingShell maxWidth="max-w-3xl" locale={locale}>
    <div lang={locale} className="space-y-6">
      {header}
      {error || !items.success ? <p role="alert">{copy.unavailable}</p>
        : !items.data.length ? <p className="text-muted-foreground">{copy.none}</p>
        : items.data.map((item) => <section key={item.tenancyId} className="space-y-5 rounded-xl border p-4 sm:p-5">
          <div>
            <h2 className="text-lg font-semibold">{homeLabel(item.propertyName, item.unitCode, locale)}</h2>
            <p className="text-sm text-muted-foreground">
              {item.returnedOn ? copy.movedOut(date(item.returnedOn)) : item.plannedReturnOn ? copy.moving(date(item.plannedReturnOn)) : null}
            </p>
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold">{copy.addressTitle}</h3>
            <p className="text-sm text-muted-foreground">{copy.addressHelp}</p>
            {item.forwardingAddress ? <div className="text-sm">
              <p className="whitespace-pre-line break-words">{item.forwardingAddress}</p>
              {item.addressProvidedAt ? <p className="text-xs text-muted-foreground">{copy.addressSaved(date(item.addressProvidedAt))}</p> : null}
            </div> : <p className="text-sm">{copy.addressNone}</p>}
            <ForwardingAddressForm tenancyId={item.tenancyId} hasAddress={Boolean(item.forwardingAddress)} locale={locale} disabled={false} />
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold">{copy.statementTitle}</h3>
            {item.statement ? <FinalStatementView statement={item.statement} locale={locale} issued />
              : <p className="text-sm text-muted-foreground">{copy.statementPending}{item.dueOn ? ` ${copy.statementDue(date(item.dueOn))}` : ""}</p>}
          </div>
        </section>)}
    </div>
  </LivingShell>;
}
