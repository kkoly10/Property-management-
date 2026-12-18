import Link from "next/link";
import { ChevronRight, CircleAlert, Mail, Phone, ShieldCheck, Wrench } from "lucide-react";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getOperatorVendorManagementPage, vendorDirectoryViews } from "@/lib/data/maintenance";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { CreateVendorForm } from "./create-vendor-form";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

const vendorDirectoryPath = "/app/vendors";

export const metadata: Metadata = { title: "Vendors" };

export default async function OperatorVendorsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const view = vendorDirectoryViews.find((option) => option === query.view) ?? "all";
  const afterId = queueCursorId(query.after, view);
  const directory = await getOperatorVendorManagementPage(organizationId, view, afterId);
  const invalidCursor = Boolean(query.after && !afterId) || directory.invalidCursor;
  const disabled = directory.mode !== "ready" || !organizationId;
  const { all, active, inactive, archived } = directory.summary;
  const filters = [
    { value: "all", label: `All (${all})` },
    { value: "active", label: `Active (${active})` },
    { value: "inactive", label: `Inactive (${inactive})` },
    { value: "archived", label: `Archived (${archived})` },
  ];

  return <div className="space-y-6">
    <div>
      <p className="text-sm text-muted-foreground">Operations</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Vendors</h1>
      <p className="mt-2 text-sm text-muted-foreground">The contractors your organization assigns to work orders.</p>
    </div>

    {directory.mode === "setup" ? <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Vendor preview</AlertTitle><AlertDescription>This sample shows the vendor directory until Supabase is connected.</AlertDescription></Alert> : null}
    {directory.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Vendors unavailable</AlertTitle><AlertDescription>{directory.requestId ? `Refresh and try again. Request ${directory.requestId}.` : "Select a workspace to see its vendors."}</AlertDescription></Alert> : null}

    {directory.canManage === false
      ? <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Assign, don&apos;t edit</AlertTitle><AlertDescription>You can assign any active vendor here to a repair at your properties. Adding or changing a vendor is done by someone who manages every property in this workspace.</AlertDescription></Alert>
      : <CreateVendorForm organizationId={organizationId} disabled={disabled} />}

    {directory.mode === "ready" && <QueueFilters path={vendorDirectoryPath} view={view} filters={filters} />}
    {directory.mode !== "error" && invalidCursor && <Alert variant="info">
      <AlertTitle>Vendor page unavailable</AlertTitle>
      <AlertDescription><Link className="font-semibold underline" href={{ pathname: vendorDirectoryPath, query: { view } }}>Return to the first page</Link> to see current vendors.</AlertDescription>
    </Alert>}
    {directory.mode !== "error" && !invalidCursor && <Card>
      <CardHeader>
        <CardTitle>Vendor directory</CardTitle>
        <CardDescription>{all} {all === 1 ? "vendor" : "vendors"} on record. Only active vendors can be assigned to new work orders.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {directory.items.length
          ? <ul className="divide-y">
              {directory.items.map((vendor) => <li key={vendor.vendorId}>
                <Link href={`/app/vendors/${vendor.vendorId}`} className="flex flex-col gap-3 p-5 transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-semibold">{vendor.displayName}</h2>
                      <Badge variant={vendor.status === "active" ? "success" : "neutral"}>{vendor.status.replaceAll("_", " ")}</Badge>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                      {vendor.email ? <span className="flex items-center gap-1.5"><Mail aria-hidden="true" className="h-3.5 w-3.5" />{vendor.email}</span> : null}
                      {vendor.phoneE164 ? <span className="flex items-center gap-1.5"><Phone aria-hidden="true" className="h-3.5 w-3.5" /><span className="font-mono">{vendor.phoneE164}</span></span> : null}
                      {!vendor.email && !vendor.phoneE164 ? <span>No contact details recorded.</span> : null}
                    </div>
                  </div>
                  <span className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
                    {vendor.workOrderCount} {vendor.workOrderCount === 1 ? "work order" : "work orders"}
                    <ChevronRight aria-hidden="true" className="h-4 w-4" />
                  </span>
                </Link>
              </li>)}
            </ul>
          : <div className="px-5 py-12 text-center">
              <Wrench aria-hidden="true" className="mx-auto h-6 w-6 text-muted-foreground" />
              <p className="mt-3 text-sm text-muted-foreground">{afterId || view !== "all" ? "No vendors on this page." : "No vendors yet. Add one above before assigning a work order."}</p>
            </div>}
        {directory.mode === "ready" && <QueuePagination path={vendorDirectoryPath} view={view} afterId={afterId} nextId={directory.nextId} />}
      </CardContent>
    </Card>}
  </div>;
}
