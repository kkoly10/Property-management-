import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CircleAlert, ShieldCheck } from "lucide-react";
import { ConversationNotifications, MessageNotificationsLink } from "@/components/messaging/conversation-notifications";
import { ConversationList } from "@/components/messaging/conversation-list";
import { QueueFilters } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getOperatorConversationPage, operatorConversationCursor, operatorConversationView } from "@/lib/data/messaging";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
const path = "/app/messages";
const filters = [{ value: "all", label: "All" }, { value: "open", label: "Open" }, { value: "history", label: "History" }];

export const metadata: Metadata = { title: "Messages" };

export default async function OperatorMessagesPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const notifications = query.view === "notifications";
  const selectedView = operatorConversationView.safeParse(query.view ?? "all");
  const view = selectedView.success ? selectedView.data : "all";
  const hasCursor = query.after !== undefined || query.afterAt !== undefined;
  const parsedCursor = operatorConversationCursor.safeParse({ conversationId: queueCursorId(query.after, view), updatedAt: query.afterAt });
  const cursor = parsedCursor.success ? parsedCursor.data : null;
  const invalidInput = hasCursor && (!cursor || !selectedView.success);
  const workspace = notifications || invalidInput ? null : await getOperatorConversationPage(organizationId, view, cursor);
  const inbox = workspace?.mode === "ready" || workspace?.mode === "setup" ? workspace : null;
  const firstPage = { pathname: path, query: { view } };
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div><p className="text-sm text-muted-foreground">Communications</p><h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Messages</h1><p className="mt-2 text-sm text-muted-foreground">Resident and owner conversations are limited by your active property scopes.</p></div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" asChild><Link href="/app/follow-ups">Follow-up queue</Link></Button>
        {!notifications ? <MessageNotificationsLink audience="operator" /> : null}
      </div>
      {notifications ? <ConversationNotifications audience="operator" organizationId={organizationId} after={query.after} /> : <>
        <QueueFilters path={path} view={view} filters={filters} />
        {invalidInput || workspace?.mode === "invalid_cursor" ? <Alert variant="info">
          <AlertTitle>This page link is invalid or no longer available.</AlertTitle>
          <AlertDescription><Link className="underline" href={firstPage}>Start at the first page</Link></AlertDescription>
        </Alert> : workspace?.mode === "no_workspace" ? <p>Select an active workspace to view its conversations.</p>
          : workspace?.mode === "error" ? <Alert variant="destructive"><CircleAlert className="h-5 w-5" /><AlertTitle>Messages unavailable</AlertTitle>
            <AlertDescription>Refresh and try again. Request {workspace.requestId}.</AlertDescription></Alert> : null}
        {inbox ? <>
          {inbox.mode === "setup" ? <Alert variant="info"><ShieldCheck className="h-5 w-5" /><AlertTitle>Messages preview</AlertTitle><AlertDescription>This sample shows the operator inbox until Supabase is connected.</AlertDescription></Alert> : null}
          <p className="text-sm text-muted-foreground">Showing {inbox.items.length} of {inbox.summary[view]} conversations</p>
          {inbox.items.length || (!cursor && view === "all") ? <ConversationList items={inbox.items} routeBase={path} /> : (
            <p className="text-sm text-muted-foreground">{cursor ? "No more conversations on this page."
              : view === "history" ? "No closed conversations." : "No open conversations."}</p>
          )}
          {cursor || inbox.nextCursor ? <nav aria-label="Conversation pages" className="flex flex-wrap gap-2">
            {cursor ? <Button size="sm" variant="outline" asChild><Link href={firstPage}>First page</Link></Button> : null}
            {inbox.nextCursor ? <Button size="sm" variant="outline" asChild><Link rel="next" href={{ pathname: path, query: {
              view, after: `${view}.${inbox.nextCursor.conversationId}`, afterAt: inbox.nextCursor.updatedAt,
            } }}>Next page</Link></Button> : null}
          </nav> : null}
        </> : null}
      </>}
    </div>
  );
}

