import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CircleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { getOperatorAnnouncementDetail, operatorAnnouncementViews } from "@/lib/data/announcements";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { AnnouncementActions } from "../announcement-manager";
import { AnnouncementMetadata, announcementsPath } from "../announcement-metadata";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Announcement", "Aviso");

export const dynamic = "force-dynamic";

export default async function OperatorAnnouncementPage({ params, searchParams }: {
  params: Promise<{ announcementId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ announcementId }, query, organizationId] = await Promise.all([params, searchParams, getActiveOrganizationId()]);
  const { mode, item, requestId } = await getOperatorAnnouncementDetail(organizationId, announcementId);
  if (!item && mode !== "error") notFound();
  const view = operatorAnnouncementViews.safeParse(query.view);

  return <div className="mx-auto max-w-5xl space-y-6">
    <Link href={{ pathname: announcementsPath, query: view.success ? { view: view.data } : {} }}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden="true" className="h-4 w-4" />Announcements
    </Link>
    {item ? <>
      <div>
        <h1 className="break-words text-3xl font-semibold tracking-[-0.035em]">{item.title}</h1>
        <AnnouncementMetadata item={item} />
      </div>
      <Card><CardContent className="space-y-4 p-5">
        <p className="whitespace-pre-wrap break-words text-sm leading-6">{item.bodyText}</p>
        <AnnouncementActions announcementId={item.announcementId} status={item.status} audienceType={item.audienceType}
          version={item.version} disabled={mode !== "ready"} />
      </CardContent></Card>
    </> : <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Announcement unavailable</AlertTitle>
      <AlertDescription>Refresh and try again. Request {requestId}.</AlertDescription></Alert>}
  </div>;
}
