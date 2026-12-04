import Link from "next/link";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { inspectionConditionLabel, inspectionDeliverySummary, inspectionPurposeLabel, residentInspection } from "@/lib/tenancies/condition-inspection";
import { InspectionResponseForm } from "./response-form";

export const dynamic = "force-dynamic";

export default async function MyConditionInspections({ searchParams }: {
  searchParams: Promise<{ inspection?: string; beforeAt?: string; beforeId?: string }>;
}) {
  const query = await searchParams;
  const selected = z.uuid().safeParse(query.inspection);
  const cursor = z.object({ beforeAt: z.iso.datetime({ offset: true }), beforeId: z.uuid() }).safeParse(query);
  const header = <header className="space-y-2">
    <Link href="/home" className="text-sm font-medium underline-offset-4 hover:underline">Back to home</Link>
    <h1 className="text-3xl font-semibold tracking-tight">Condition inspections</h1>
  </header>;

  if (!getPublicSupabaseConfig()) return <div className="mx-auto max-w-3xl space-y-5">{header}<p>Shared inspections appear here when your workspace is connected.</p></div>;

  const client = await createClient();
  const [{ data, error }, selectedResult] = await Promise.all([
    client.rpc("list_my_condition_inspections", {
      p_before_at: cursor.success ? cursor.data.beforeAt : null,
      p_before_id: cursor.success ? cursor.data.beforeId : null,
    }),
    selected.success ? client.rpc("get_my_condition_inspection", { p_delivery_id: selected.data }) : null,
  ]);
  const list = z.array(inspectionDeliverySummary).safeParse(data);
  const detail = residentInspection.safeParse(selectedResult?.data);
  const items = list.success ? list.data.slice(0, 25) : [];
  const after = items.at(-1);

  return <div className="mx-auto max-w-3xl space-y-5">
    {header}
    {query.inspection && !detail.success ? <p role="alert">This inspection is unavailable.</p> : null}
    {detail.success ? <section className="space-y-4 rounded-xl border p-4 sm:p-5">
      <div>
        <h2 className="text-lg font-semibold">{inspectionPurposeLabel[detail.data.purpose]} inspection</h2>
        <p className="text-sm text-muted-foreground">Observed <time dateTime={detail.data.observedOn}>{detail.data.observedOn}</time></p>
      </div>
      <dl className="divide-y">
        {detail.data.checklist.map((item, index) => <div className="space-y-1 py-2" key={index}>
          <dt className="break-words font-medium">{item.label}</dt>
          <dd className="text-sm">{inspectionConditionLabel[item.condition]}</dd>
          {item.notes ? <dd className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{item.notes}</dd> : null}
        </div>)}
      </dl>
      {detail.data.notes ? <p className="whitespace-pre-wrap break-words text-sm">{detail.data.notes}</p> : null}
      {detail.data.decision ? <div className="rounded-lg border p-3 text-sm">
        <p className="font-medium">{detail.data.decision === "acknowledged" ? "Receipt acknowledged" : "Disagreement recorded"}</p>
        {detail.data.comment ? <p className="whitespace-pre-wrap break-words">{detail.data.comment}</p> : null}
      </div> : <InspectionResponseForm key={detail.data.deliveryId} deliveryId={detail.data.deliveryId} operationId={crypto.randomUUID()} />}
    </section> : null}
    <section className="space-y-3 rounded-xl border p-4 sm:p-5">
      <h2 className="text-lg font-semibold">Shared reports</h2>
      {error || !list.success ? <p role="alert">Your inspections could not be loaded.</p> : null}
      {list.success && !items.length ? <p className="text-sm text-muted-foreground">No shared inspections on this page.</p> : null}
      {items.length ? <ul className="divide-y">
        {items.map((item) => <li className="py-2" key={item.deliveryId}>
          <Link className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
            href={{ pathname: "/home/inspections", query: { inspection: item.deliveryId } }}>
            {inspectionPurposeLabel[item.purpose]} · {item.observedOn}
          </Link>
        </li>)}
      </ul> : null}
      <div className="flex flex-wrap gap-2">
        {cursor.success ? <Button asChild variant="outline"><Link href="/home/inspections">Newest inspections</Link></Button> : null}
        {list.success && list.data.length > 25 && after ? <Button asChild variant="outline">
          <Link href={{ pathname: "/home/inspections", query: { beforeAt: after.deliveredAt, beforeId: after.deliveryId } }}>Older inspections</Link>
        </Button> : null}
      </div>
    </section>
  </div>;
}
