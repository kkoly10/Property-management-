import Link from "next/link";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { LivingShell } from "@/components/living/living-shell";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { createClient } from "@/lib/supabase/server";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { inspectionDeliverySummary, residentDepositNotices, residentInspection } from "@/lib/tenancies/condition-inspection";
import { portalHref } from "@/lib/portal-href";
import { formatBalance } from "@/lib/tenancies/format-balance";
import { InspectionResponseForm } from "./response-form";
import { inspectionCopy } from "./inspection-copy";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Condition inspections", "Inspecciones de condición");

export const dynamic = "force-dynamic";

export default async function MyConditionInspections({ searchParams }: {
  searchParams: Promise<{ inspection?: string; beforeAt?: string; beforeId?: string; lang?: string | string[] }>;
}) {
  const query = await searchParams;
  const locale = authEntryLocale(query.lang);
  const copy = inspectionCopy[locale];
  const path = "/home/inspections";
  const language = locale === "es-MX" ? { lang: locale } : {};
  const date = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeZone: "UTC" });
  const dateLabel = (value: string) => locale === "es-MX" ? date.format(new Date(value)) : value;
  const selected = z.uuid().safeParse(query.inspection);
  const cursor = z.object({ beforeAt: z.iso.datetime({ offset: true }), beforeId: z.uuid() }).safeParse(query);
  const header = <header className="space-y-2">
    <Link href={portalHref("/home", locale)} className="text-sm font-medium underline-offset-4 hover:underline">{copy.home}</Link>
    <h1 className="text-3xl font-semibold tracking-tight">{copy.title}</h1>
  </header>;

  if (!getPublicSupabaseConfig()) {
    return <LivingShell maxWidth="max-w-3xl" locale={locale}>
      <div lang={locale} className="space-y-5">{header}<p>{copy.preview}</p></div>
    </LivingShell>;
  }

  const client = await createClient();
  const [{ data, error }, selectedResult, noticeResult] = await Promise.all([
    client.rpc("list_my_condition_inspections", {
      p_before_at: cursor.success ? cursor.data.beforeAt : null,
      p_before_id: cursor.success ? cursor.data.beforeId : null,
    }),
    selected.success ? client.rpc("get_my_condition_inspection", { p_delivery_id: selected.data }) : null,
    selected.success ? client.rpc("get_my_inspection_deposit_notices", { p_delivery_id: selected.data }) : null,
  ]);
  const list = z.array(inspectionDeliverySummary).safeParse(data);
  const detail = residentInspection.safeParse(selectedResult?.data);
  const notices = residentDepositNotices.safeParse(noticeResult?.data);
  const auth = detail.success && !detail.data.decision ? await client.auth.getUser() : null;
  const actorId = auth?.error ? null : auth?.data.user?.id;
  const items = list.success ? list.data.slice(0, 25) : [];
  const after = items.at(-1);

  return <LivingShell maxWidth="max-w-3xl" locale={locale}>
    <div lang={locale} className="space-y-5">
      {header}
      {query.inspection && !detail.success ? <p role="alert">{copy.deliveryUnavailable}</p> : null}
      {detail.success ? <section className="space-y-4 rounded-xl border p-4 sm:p-5">
        <div>
          <h2 className="text-lg font-semibold">{copy.purposeTitle[detail.data.purpose]}</h2>
          <p className="text-sm text-muted-foreground">{copy.observed} <time dateTime={detail.data.observedOn}>{dateLabel(detail.data.observedOn)}</time></p>
        </div>
        <dl className="divide-y">
          {detail.data.checklist.map((item, index) => <div className="space-y-1 py-2" key={index}>
            <dt className="break-words font-medium">{item.label}</dt>
            <dd className="text-sm">{copy.conditions[item.condition]}</dd>
            {item.notes ? <dd className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{item.notes}</dd> : null}
          </div>)}
        </dl>
        {detail.data.notes ? <p className="whitespace-pre-wrap break-words text-sm">{detail.data.notes}</p> : null}
        {notices.success && notices.data.length ? <section className="space-y-2 rounded-lg border p-3">
          <h3 className="font-semibold">{copy.depositNotices}</h3>
          <ul className="divide-y">
            {notices.data.map((notice) => <li id={`deposit-notice-${notice.id}`} key={notice.id} className="space-y-1 py-2 text-sm">
              <p className="font-medium">
                {copy.notices[notice.kind]} · <time dateTime={notice.effectiveOn}>{dateLabel(notice.effectiveOn)}</time>
                {notice.kind !== "correction" ? ` · ${formatBalance(notice.amountMinor, notice.currency, locale)}` : ""}
              </p>
              <p className="whitespace-pre-wrap break-words">{notice.explanation}</p>
              {notice.hasCorrection ? <p className="text-muted-foreground">{copy.corrected}</p> : null}
              {notice.correctedNoticeId ? <a href={`#deposit-notice-${notice.correctedNoticeId}`} className="underline">{copy.originalNotice}</a> : null}
            </li>)}
          </ul>
        </section> : null}
        {detail.data.decision ? <div className="rounded-lg border p-3 text-sm">
          <p className="font-medium">{copy[detail.data.decision]}</p>
          {detail.data.comment ? <p className="whitespace-pre-wrap break-words">{detail.data.comment}</p> : null}
        </div> : actorId ? <InspectionResponseForm key={`${actorId}/${detail.data.deliveryId}`} actorId={actorId}
          deliveryId={detail.data.deliveryId} operationId={crypto.randomUUID()} locale={locale} />
          : <p role="alert">{copy.signInAgain}</p>}
      </section> : null}
      <section className="space-y-3 rounded-xl border p-4 sm:p-5">
        <h2 className="text-lg font-semibold">{copy.register}</h2>
        {error || !list.success ? <p role="alert">{copy.listUnavailable}</p> : null}
        {list.success && !items.length ? <p className="text-sm text-muted-foreground">{copy.empty}</p> : null}
        {items.length ? <ul className="divide-y">
          {items.map((item) => <li className="py-2" key={item.deliveryId}>
            <Link className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
              href={{ pathname: path, query: { inspection: item.deliveryId, ...language } }}>
              {copy.purpose[item.purpose]} · {dateLabel(item.observedOn)}
            </Link>
          </li>)}
        </ul> : null}
        <div className="flex flex-wrap gap-2">
          {cursor.success ? <Button asChild variant="outline"><Link href={portalHref(path, locale)}>{copy.newest}</Link></Button> : null}
          {list.success && list.data.length > 25 && after ? <Button asChild variant="outline">
            <Link href={{ pathname: path, query: { beforeAt: after.deliveredAt, beforeId: after.deliveryId, ...language } }}>{copy.older}</Link>
          </Button> : null}
        </div>
      </section>
    </div>
  </LivingShell>;
}
