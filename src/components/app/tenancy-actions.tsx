import Link from "next/link";
import { Button } from "@/components/ui/button";

export type TenancyActionStatus = "scheduled" | "active" | "notice_given" | "move_out_in_progress" | "closed";

type TenancyAction = { label: string; href: string };

/**
 * The next steps a tenancy can take, by status, using the tenancy pages that already exist. Each page
 * still checks access and state itself; this only decides which doors to show.
 *
 * - Move-in (keys and condition, or releasing a reservation) while it is scheduled or started.
 * - Renew while it is started or notice has been given.
 * - Close out from the moment it has started; a scheduled tenancy cannot be closed out yet.
 * - A closed tenancy, or a person who cannot manage leases, can only view the closeout record.
 */
export function tenancyActions(tenancyId: string, status: TenancyActionStatus, canManage = true): TenancyAction[] {
  const base = `/app/tenancies/${tenancyId}`;
  if (status === "closed" || !canManage) return [{ label: "View closeout", href: `${base}/closeout` }];
  const actions: TenancyAction[] = [];
  if (status === "scheduled" || status === "active") actions.push({ label: "Move-in", href: `${base}/move-in` });
  if (status === "active" || status === "notice_given") actions.push({ label: "Renew", href: `${base}/renewal` });
  if (status !== "scheduled") actions.push({ label: "Close out", href: `${base}/closeout` });
  return actions;
}

export function TenancyActions({ tenancyId, status, canManage = true }: {
  tenancyId: string;
  status: TenancyActionStatus;
  canManage?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2 sm:justify-end">
      {tenancyActions(tenancyId, status, canManage).map((action) => (
        <Button key={action.href} asChild size="sm" variant="outline">
          <Link href={action.href}>{action.label}</Link>
        </Button>
      ))}
    </div>
  );
}
