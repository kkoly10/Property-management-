import Link from "next/link";
import type { Metadata } from "next";
import { ArrowLeft, BellRing, CircleAlert, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getOnCallSchedule } from "@/lib/data/on-call";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { formatWorkOrderVisitTime } from "@/lib/operations/work-order-visits";
import { ScheduleShiftForm, ShiftRow, type OnCallShiftView } from "./on-call-schedule";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "On-call schedule" };

const ROLE_LABELS: Record<string, string> = {
  org_owner: "Owner",
  org_admin: "Admin",
  property_manager: "Property manager",
  maintenance_coordinator: "Maintenance coordinator",
  maintenance_technician: "Technician",
};

export default async function OnCallPage() {
  const organizationId = await getActiveOrganizationId();
  const result = await getOnCallSchedule(organizationId);

  const header = <PageHeader
    context={<Link href="/app/maintenance" className="inline-flex items-center gap-1.5 hover:text-foreground">
      <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />Maintenance
    </Link>}
    title="On-call schedule"
    description="Who answers emergencies. When a resident reports an emergency, the person on call for that property is paged by email, push and text, and becomes responsible for it. If nobody answers within 20 minutes, the property’s managers are paged too."
  />;

  if (result.mode !== "ready" || !organizationId) {
    return <div className="mx-auto max-w-[1080px] space-y-6">
      {header}
      {result.mode === "setup"
        ? <Alert variant="info"><ShieldCheck aria-hidden="true" className="h-5 w-5" /><AlertTitle>Preview</AlertTitle><AlertDescription>Connect Supabase to schedule on-call shifts.</AlertDescription></Alert>
        : <Alert variant="destructive"><CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{result.mode === "error" && result.denied ? "No maintenance access" : "Schedule unavailable"}</AlertTitle>
          <AlertDescription>{result.mode === "error" && result.denied ? "Ask an admin for maintenance access to see the on-call schedule." : "Refresh and try again."}</AlertDescription>
        </Alert>}
    </div>;
  }

  const { schedule } = result;
  const shifts: OnCallShiftView[] = schedule.shifts.map((shift) => ({
    id: shift.id,
    name: shift.name,
    place: shift.propertyName ?? "Every property",
    startsLabel: formatWorkOrderVisitTime(shift.startsAt, schedule.timeZone),
    endsLabel: formatWorkOrderVisitTime(shift.endsAt, schedule.timeZone),
    onCallNow: shift.onCallNow,
    canCancel: shift.canCancel,
  }));
  const now = shifts.filter((shift) => shift.onCallNow);
  const upcoming = shifts.filter((shift) => !shift.onCallNow);
  const canSchedule = schedule.canScheduleAllProperties || schedule.properties.length > 0;

  return <div className="mx-auto max-w-[1080px] space-y-6">
    {header}
    {now.length === 0 ? <Alert variant="warning">
      <BellRing aria-hidden="true" className="h-5 w-5" />
      <AlertTitle>Nobody is on call right now</AlertTitle>
      <AlertDescription>An emergency reported now pages the person responsible for the request, then the property’s managers if nobody answers.</AlertDescription>
    </Alert> : null}

    <WorkspacePanel title="On call now" bodyClassName="p-0">
      {now.length ? <ul className="divide-y">{now.map((shift) => <ShiftRow key={shift.id} organizationId={organizationId} shift={shift} />)}</ul>
        : <p className="px-5 py-4 text-sm text-muted-foreground sm:px-6">No shift is running.</p>}
    </WorkspacePanel>

    <WorkspacePanel title="Coming up" bodyClassName="p-0">
      {upcoming.length ? <ul className="divide-y">{upcoming.map((shift) => <ShiftRow key={shift.id} organizationId={organizationId} shift={shift} />)}</ul>
        : <p className="px-5 py-4 text-sm text-muted-foreground sm:px-6">No shifts scheduled.</p>}
    </WorkspacePanel>

    {canSchedule ? <ScheduleShiftForm
      organizationId={organizationId}
      canScheduleAllProperties={schedule.canScheduleAllProperties}
      properties={schedule.properties}
      people={schedule.people.map((person) => ({ ...person, roleLabel: ROLE_LABELS[person.roleCode] ?? "Team member" }))}
    /> : null}
  </div>;
}
