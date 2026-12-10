import Link from "next/link";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Button } from "@/components/ui/button";
import {
  conversationNotificationPaths,
  getConversationNotifications,
  type ConversationNotificationAudience,
} from "@/lib/data/conversation-notifications";
import { conversationMessageAnchor } from "@/lib/validation/messaging";

export function MessageNotificationsLink({ audience }: { audience: ConversationNotificationAudience }) {
  return <Button asChild variant="outline" size="sm">
    <Link href={{ pathname: conversationNotificationPaths[audience], query: { view: "notifications" } }}>Message notifications</Link>
  </Button>;
}

export async function ConversationNotifications({ audience, organizationId = null, after }: {
  audience: ConversationNotificationAudience;
  organizationId?: string | null;
  after?: string | string[];
}) {
  const path = conversationNotificationPaths[audience];
  const page = await getConversationNotifications(audience, organizationId, after);
  const timeFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
  const firstPage = { pathname: path, query: { view: "notifications" } };

  return <div className="space-y-4">
    <Button asChild variant="ghost" size="sm"><Link href={path}>Back to conversations</Link></Button>
    <WorkspacePanel title="Message notifications" bodyClassName="px-5 py-4 sm:px-6"
      description={page.status === "ready" ? `${page.total} ${page.total === 1 ? "notification" : "notifications"}` : undefined}>
      {page.status === "setup" ? <p className="text-sm text-muted-foreground">Message notifications become available when Supabase is connected.</p>
        : page.status === "no_workspace" ? <p className="text-sm">Select an active workspace to view its message notifications.</p>
        : page.status === "invalid" ? <p className="text-sm">This notification page is unavailable. <Link href={firstPage} className="underline">Return to the first page</Link>.</p>
        : page.status === "error" ? <p role="alert" className="text-sm">Message notifications could not be loaded. Refresh to try again.</p>
        : <>
          {page.items.length ? <ul aria-label="Received message notifications" className="divide-y">
            {page.items.map((item) => (
              <li key={item.id} className="py-3 first:pt-0">
                <Link className="font-medium hover:underline" href={{
                  pathname: `${path}/${item.conversationId}`, hash: conversationMessageAnchor(item.messageId),
                }}>{item.subject}</Link>
                <p className="mt-1 text-sm text-muted-foreground">
                  {item.propertyName ? `${item.propertyName} · ` : null}
                  <time dateTime={item.createdAt}>{timeFormat.format(new Date(item.createdAt))}</time>
                </p>
              </li>
            ))}
          </ul> : <p className="text-sm text-muted-foreground">{page.afterId ? "No more message notifications." : "No message notifications."}</p>}
          <QueuePagination path={path} view="notifications" afterId={page.afterId} nextId={page.nextId} />
        </>}
    </WorkspacePanel>
  </div>;
}
