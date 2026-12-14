import { Badge } from "@/components/ui/badge";
import type { AnnouncementAudience, OperatorAnnouncement } from "@/lib/data/announcements";

export const announcementsPath = "/app/announcements";

export const announcementAudienceLabels: Record<AnnouncementAudience, string> = {
  organization_residents: "All organization residents",
  property_residents: "All property residents",
  selected_tenancies: "Selected tenancies",
  owners: "Property owners",
};

export function AnnouncementMetadata({ item }: { item: OperatorAnnouncement }) {
  const variant = item.status === "published" ? "success" : item.status === "canceled" ? "neutral" : "warning";
  return <div className="mt-2 space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={variant}>{item.status}</Badge>
      <Badge variant="neutral">{announcementAudienceLabels[item.audienceType]}</Badge>
      <span className="text-xs text-muted-foreground">{item.locale}</span>
    </div>
    <p className="text-xs text-muted-foreground">{item.propertyName ?? "Organization-wide"} · {item.deliveryCount} {item.deliveryCount === 1 ? "delivery" : "deliveries"} · v{item.version}</p>
  </div>;
}
