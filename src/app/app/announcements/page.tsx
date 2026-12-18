import Link from "next/link";
import { CircleAlert, ShieldCheck } from "lucide-react";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { announcementCursor, announcementCursorToken, getOperatorAnnouncementComposerOptions,
  getOperatorAnnouncementPage, operatorAnnouncementViews } from "@/lib/data/announcements";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { AnnouncementActions, AnnouncementComposer } from "./announcement-manager";
import { AnnouncementMetadata, announcementsPath } from "./announcement-metadata";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Announcements", "Avisos");

export const dynamic = "force-dynamic";

export default async function OperatorAnnouncementsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const parsedView = operatorAnnouncementViews.safeParse(query.view);
  const view = parsedView.success ? parsedView.data : "all";
  const after = announcementCursor(query.after, view);
  const [register, composer] = await Promise.all([
    getOperatorAnnouncementPage(organizationId, view, after),
    getOperatorAnnouncementComposerOptions(organizationId),
  ]);
  const invalidCursor = Boolean(query.after && (!after || !parsedView.success)) || register.invalidCursor;
  const { all, pending, history } = register.summary;
  const filters = [
    { value: "all", label: `All (${all})` },
    { value: "pending", label: `Pending (${pending})` },
    { value: "history", label: `History (${history})` },
  ];

  return <div className="mx-auto max-w-5xl space-y-6">
    <div><p className="text-sm text-muted-foreground">Communications</p><h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Announcements</h1><p className="mt-2 text-sm text-muted-foreground">Publish transactional updates to residents or owners.</p></div>
    {register.mode === "setup" && <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Announcements preview</AlertTitle><AlertDescription>This sample shows the announcement workflow until Supabase is connected.</AlertDescription></Alert>}
    {composer.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Announcement composer unavailable</AlertTitle>
      <AlertDescription>{composer.requestId ? `Refresh and try again. Request ${composer.requestId}.` : "Select a workspace to publish an announcement."}</AlertDescription>
    </Alert> : <AnnouncementComposer key={organizationId} properties={composer.properties} tenancies={composer.tenancies} disabled={composer.mode !== "ready"} />}

    <Card>
      <CardHeader>
        <CardTitle>Announcement register</CardTitle>
        {register.mode === "ready" && <QueueFilters path={announcementsPath} view={view} filters={filters} />}
      </CardHeader>
      <CardContent className="space-y-3">
        {register.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Announcements unavailable</AlertTitle>
          <AlertDescription>{register.requestId ? `Refresh and try again. Request ${register.requestId}.` : "Select a workspace to see its announcements."}</AlertDescription>
        </Alert> : invalidCursor ? <Alert variant="info"><AlertTitle>Announcement page unavailable</AlertTitle>
          <AlertDescription><Link className="font-semibold underline" href={{ pathname: announcementsPath, query: { view } }}>Return to the first page</Link> to see current announcements.</AlertDescription>
        </Alert> : <>
          {register.items.length ? <ul className="divide-y">
            {register.items.map((item) => <li key={item.announcementId} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <h2 className="break-words font-semibold"><Link className="rounded-sm hover:underline focus-visible:outline-ring" prefetch={false} href={{
                  pathname: `${announcementsPath}/${item.announcementId}`, query: { view },
                }}>{item.title}</Link></h2>
                <AnnouncementMetadata item={item} />
              </div>
              <AnnouncementActions announcementId={item.announcementId} audienceType={item.audienceType}
                status={item.status} version={item.version} disabled={register.mode !== "ready"} />
            </li>)}
          </ul> : <p className="py-8 text-center text-sm text-muted-foreground">{view === "all" ? "No announcements yet." : "No announcements in this view."}</p>}
          {register.mode === "ready" && <QueuePagination path={announcementsPath} view={view}
            afterId={after ? announcementCursorToken(after) : null}
            nextId={register.nextCursor ? announcementCursorToken(register.nextCursor) : null} />}
        </>}
      </CardContent>
    </Card>
  </div>;
}
