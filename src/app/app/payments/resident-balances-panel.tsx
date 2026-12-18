import Link from "next/link";
import { EmptyState } from "@/components/crecy/empty-state";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { OperatorReceivablePage } from "@/lib/data/finance";
import { receivableRegisterSearch } from "@/lib/data/operator-receivable-register";
import type { PaymentExportProperty } from "@/lib/validation/payment-exports";
import { unitLabel } from "@/lib/format/home-label";

const anchor = "/app/payments#resident-balances";

export function ResidentBalancesPanel({ page, properties, paymentSearch, propertyId, afterId, tenancyId }: {
  page: OperatorReceivablePage;
  properties: PaymentExportProperty[];
  paymentSearch: URLSearchParams;
  propertyId: string | null;
  afterId: string | null;
  tenancyId: string | null;
}) {
  function balanceHref(selection: Parameters<typeof receivableRegisterSearch>[0]) {
    const search = new URLSearchParams([...paymentSearch, ...receivableRegisterSearch(selection)]);
    return search.size ? `/app/payments?${search}#resident-balances` : anchor;
  }

  return <div id="resident-balances" className="scroll-mt-24">
    <WorkspacePanel title="Resident balances" description="Remaining amounts reflect allocations posted to accounts receivable." bodyClassName="p-0">
      {page.mode === "error" ? (
        <EmptyState title="Resident balances unavailable" description="Refresh to review current balances." className="py-10" />
      ) : <>
        {properties.length > 0 ? <form action={anchor} method="get" className="flex flex-wrap items-end gap-3 border-b px-5 py-4 sm:px-6">
          {[...paymentSearch].map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
          <div className="min-w-44 flex-1 space-y-2 sm:max-w-xs">
            <Label htmlFor="balance-property">Balance property</Label>
            <select id="balance-property" name="balanceProperty" defaultValue={propertyId ?? ""}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm shadow-sm">
              <option value="">All properties</option>
              {properties.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </div>
          <Button type="submit" variant="outline">Filter balances</Button>
        </form> : null}
        {page.unavailable ? <p className="px-5 py-6 text-sm text-muted-foreground">
          This balance selection is unavailable. <Link href={balanceHref({ propertyId: null })} className="font-medium underline">Clear balance filters</Link>
        </p> : page.items.length ? (
          <div className="divide-y">
            {tenancyId ? null : <p className="px-5 py-3 text-sm text-muted-foreground sm:px-6">Showing {page.items.length} of {page.total} resident balances</p>}
            {page.items.map((item) => {
              const money = new Intl.NumberFormat("en-US", { style: "currency", currency: item.currencyCode });
              return <div key={item.tenancyId} className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1.1fr)_minmax(150px,.7fr)_minmax(180px,.8fr)] sm:items-center sm:px-6">
                <div>
                  {tenancyId ? <p className="font-semibold">{item.propertyName}</p> : <Link
                    className="font-semibold underline-offset-4 hover:underline" href={balanceHref({ propertyId, tenancyId: item.tenancyId })}>
                    {item.propertyName}
                  </Link>}
                  <p className="mt-1 text-xs text-muted-foreground">{unitLabel(item.unitCode)}{item.tenancyStatus === "closed" ? " · Former tenancy" : ""}</p>
                  <Link className="mt-1 inline-block text-xs font-medium underline-offset-4 hover:underline" href={`/app/tenancies/${item.tenancyId}`}>Charges and rent</Link>
                </div>
                <p data-financial-value className="font-semibold">{money.format(item.balanceMinor / 100)}</p>
                <div className="sm:text-right">
                  <p className="text-sm">{item.nextDueDate ?? "No upcoming charge"}</p>
                  {item.nextDueAmountMinor != null ? <p data-financial-value className="mt-1 text-xs text-muted-foreground">{money.format(item.nextDueAmountMinor / 100)} remaining</p> : null}
                </div>
              </div>;
            })}
          </div>
        ) : <EmptyState title="No resident balances" description="Open receivables will appear here when charges are posted." className="py-10" />}
        {!page.unavailable && (tenancyId || afterId || page.nextId) ? <nav aria-label="Resident balance pages" className="flex flex-wrap gap-3 border-t px-5 py-4 sm:px-6">
          {tenancyId || afterId ? <Button asChild size="sm" variant="outline"><Link href={balanceHref({ propertyId })}>
            {tenancyId ? "Back to resident balances" : "First balance page"}
          </Link></Button> : null}
          {page.nextId ? <Button asChild size="sm" variant="outline"><Link rel="next" href={balanceHref({ propertyId, afterId: page.nextId })}>Next balance page</Link></Button> : null}
        </nav> : null}
      </>}
    </WorkspacePanel>
  </div>;
}
