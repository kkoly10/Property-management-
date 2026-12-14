import Link from "next/link";
import { z } from "zod";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { vendorSettlementRecordSchema } from "@/lib/data/vendor-settlement-history";
import { createClient } from "@/lib/supabase/server";
import { VendorSettlementForm } from "./vendor-settlement-form";

const vendorSettlement = z.object({
  amountMinor: z.string().regex(/^\d+$/),
  currency: z.enum(["USD", "CAD", "MXN"]),
  costDate: z.iso.date(),
  canManage: z.boolean(),
  hasMfa: z.boolean(),
  records: z.array(vendorSettlementRecordSchema),
});

export async function VendorSettlementPanel({ organizationId, workOrderId, requestId }: {
  organizationId: string;
  workOrderId: string;
  requestId: string;
}) {
  const client = await createClient();
  const { data } = await client.rpc("get_work_order_vendor_settlement", { p_organization_id: organizationId, p_work_order_id: workOrderId });
  const parsed = vendorSettlement.safeParse(data);
  if (!parsed.success) return null;
  const { amountMinor, currency, costDate, canManage, hasMfa, records } = parsed.data;
  const reviewAuth = canManage && hasMfa ? await client.auth.getUser().catch(() => null) : null;
  const actorId = reviewAuth?.error ? null : reviewAuth?.data.user?.id ?? null;
  const active = records.find((item) => item.reversalReason === null);
  const mfa = `/settings/security/mfa?returnTo=${encodeURIComponent(`/app/maintenance/${requestId}`)}`;
  const total = new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amountMinor) / 100);
  return <div id={`vendor-payable-${workOrderId}`} className="scroll-mt-24">
    <WorkspacePanel title="Vendor payable" description={`${total} · ${active ? "External payment recorded" : "Open payable"}`}>
      <div className="space-y-4">
        {records.length ? <ul className="divide-y">
          {records.map((record) => <li key={record.id} className="space-y-1 py-2 text-sm">
            <p className="break-words font-medium">{record.externalReference} · {record.date}</p>
            <p className="break-words text-muted-foreground">{record.reversalReason ? `Corrected · ${record.reversalReason}` : record.method.replace("_", " ")}</p>
          </li>)}
        </ul> : null}
        {records.length ? <Link className="inline-block text-sm font-medium underline"
          href={`/app/maintenance/${requestId}/vendor-settlements`}>Vendor payment history</Link> : null}
        {canManage && !hasMfa ? <Link className="text-sm font-medium underline" href={mfa}>Verify with MFA to update the payable</Link> : null}
        {canManage && hasMfa ? <VendorSettlementForm key={workOrderId} organizationId={organizationId} actorId={actorId}
          workOrderId={workOrderId} requestId={requestId} costDate={costDate} settlementId={active?.id} /> : null}
      </div>
    </WorkspacePanel>
  </div>;
}
