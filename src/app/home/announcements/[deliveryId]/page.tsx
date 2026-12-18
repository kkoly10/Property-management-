import { RecipientAnnouncementExact } from "@/components/crecy/recipient-announcement-register";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Announcement", "Aviso");

export const dynamic = "force-dynamic";

export default async function AnnouncementDetailPage({ params, searchParams }: {
  params: Promise<{ deliveryId: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [{ deliveryId }, { lang }] = await Promise.all([params, searchParams]);
  return RecipientAnnouncementExact({ surface: "resident", deliveryId, lang });
}
