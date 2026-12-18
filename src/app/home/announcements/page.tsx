import { RecipientAnnouncementRegister } from "@/components/crecy/recipient-announcement-register";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Announcements", "Avisos");

export const dynamic = "force-dynamic";

export default async function AnnouncementHistoryPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return RecipientAnnouncementRegister({ surface: "resident", query: await searchParams });
}
