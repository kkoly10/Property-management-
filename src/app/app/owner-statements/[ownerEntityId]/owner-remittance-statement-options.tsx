import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { OwnerRemittanceStatementSeries } from "@/lib/data/owner-statements";

export function OwnerRemittanceStatementOptions({ series, statementId, afterId, currency, href }: {
  series: OwnerRemittanceStatementSeries;
  statementId: string | null;
  afterId: string | null;
  currency: string;
  href: (statementId: string | null, afterId?: string | null) => string;
}) {
  if (series.mode === "unavailable") return null;
  if (series.mode === "cursorUnavailable") return <p className="text-sm text-muted-foreground">
    This statement page is unavailable. <Link href={href(statementId)} className="font-medium underline">Start from the first page</Link>
  </p>;
  if (series.mode !== "ready" || (!series.items.length && !afterId)) return null;
  const money = new Intl.NumberFormat("en-US", { style: "currency", currency });

  return <Card>
    <CardHeader><CardTitle>Statements with payable balances</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      {series.items.length ? <ul className="divide-y rounded-lg border">
        {series.items.map((statement) => {
          const selected = statement.statementSnapshotId === statementId;
          const period = `${statement.periodStart} – ${statement.periodEnd}`;
          return <li key={statement.statementSeriesId} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
            <div>
              <p className="font-medium">{period} · v{statement.versionNumber}</p>
              <p className="mt-1 text-muted-foreground">{money.format(statement.availableToRemitMinor / 100)} available</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <a href={`/api/v1/owner-statements/${statement.statementSnapshotId}/export`}
                aria-label={`Download CSV for ${period}, version ${statement.versionNumber}`} className="font-medium underline">CSV</a>
              {selected ? <span className="font-medium">Selected</span> : <Button size="sm" variant="outline" asChild>
                <Link href={`${href(statement.statementSnapshotId, afterId)}#owner-remittance`}
                  aria-label={`Select statement for ${period}, version ${statement.versionNumber}`}>Select statement</Link>
              </Button>}
            </div>
          </li>;
        })}
      </ul> : <p className="text-sm text-muted-foreground">No payable statements on this page.</p>}
      {afterId || series.nextId ? <nav aria-label="Payable statement pages" className="flex flex-wrap gap-4 text-sm">
        {afterId ? <Link href={href(statementId)} className="font-medium underline">First page</Link> : null}
        {series.nextId ? <Link href={href(statementId, series.nextId)} rel="next" className="font-medium underline">Next page</Link> : null}
      </nav> : null}
    </CardContent>
  </Card>;
}
