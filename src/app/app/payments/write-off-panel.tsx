import Link from "next/link";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Button } from "@/components/ui/button";
import type { WriteOffPage } from "@/lib/data/finance";
import { writeOffSearch } from "@/lib/data/operator-write-off-query";
import { WriteOffChargesForm } from "./write-off-charges-form";
import { homeLabel } from "@/lib/format/home-label";

export function WriteOffPanel({ page, retained, actorId, afterId, invalid }: {
  page: WriteOffPage; retained: URLSearchParams; actorId: string | null; afterId: string | null; invalid: boolean;
}) {
  if (!invalid && !page.unavailable && !page.selected && !page.tenancies.length && !afterId) return null;

  function href(selection: Parameters<typeof writeOffSearch>[0] = {}) {
    const search = new URLSearchParams([...retained, ...writeOffSearch(selection)]);
    return `/app/payments${search.size ? `?${search}` : ""}#write-offs`;
  }

  return <div id="write-offs" className="scroll-mt-24">
    <WorkspacePanel title="Uncollectible receivables" description="Write-offs post bad-debt expense against accounts receivable and can only be corrected by reversal." bodyClassName="p-0">
      {page.mode === "error" ? <p role="alert" className="px-5 py-6 text-sm text-muted-foreground">Write-off options are unavailable. Refresh to try again.</p>
        : invalid || page.unavailable ? <p className="px-5 py-6 text-sm text-muted-foreground">
          This write-off selection is unavailable. <Link href={href()} className="font-medium underline">Start from the first write-off page</Link>
        </p> : page.selected && page.organizationId ? <div className="space-y-3 px-5 py-5 sm:px-6">
          <p className="font-semibold">{page.selected.householdName}</p>
          <p className="text-sm text-muted-foreground">{homeLabel(page.selected.propertyName, page.selected.unitCode)}{page.selected.tenancyStatus === "closed" ? " · Former tenancy" : ""}</p>
          {page.mode === "ready" && !actorId ? <p role="alert" className="text-sm text-muted-foreground">Reopen this page with your signed-in account before writing off a charge.</p> : null}
          <WriteOffChargesForm key={`${page.organizationId}.${page.selected.tenancyId}`} organizationId={page.organizationId}
            actorId={actorId} tenancyId={page.selected.tenancyId} currencyCode={page.selected.currencyCode} disabled={page.mode !== "ready" || !actorId}
            initialPage={{ charges: page.charges, total: page.total, nextId: page.nextId }} returnHref={href()} />
        </div> : <>
          {page.tenancies.length ? <>
            <p className="border-b px-5 py-3 text-sm text-muted-foreground sm:px-6">Showing {page.tenancies.length} of {page.total} tenancies</p>
            <ul className="divide-y">{page.tenancies.map((tenancy) => <li key={tenancy.tenancyId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6">
              <div>
                <p className="font-semibold">{tenancy.householdName}</p>
                <p className="mt-1 text-sm text-muted-foreground">{homeLabel(tenancy.propertyName, tenancy.unitCode)}{tenancy.tenancyStatus === "closed" ? " · Former tenancy" : ""}</p>
              </div>
              <Button asChild variant="outline" size="sm"><Link href={href({ tenancyId: tenancy.tenancyId })}
                aria-label={`Write off uncollectible for ${tenancy.householdName}`}>Write off uncollectible</Link></Button>
            </li>)}</ul>
          </> : <p className="px-5 py-6 text-sm text-muted-foreground">No tenancies on this page.</p>}
          {afterId || page.nextId ? <nav aria-label="Write-off tenancy pages" className="flex flex-wrap gap-3 border-t px-5 py-4 sm:px-6">
            {afterId ? <Button asChild variant="outline" size="sm"><Link href={href()}>First write-off page</Link></Button> : null}
            {page.nextId ? <Button asChild variant="outline" size="sm"><Link rel="next" href={href({ afterId: page.nextId })}>Next write-off page</Link></Button> : null}
          </nav> : null}
        </>}
    </WorkspacePanel>
  </div>;
}
