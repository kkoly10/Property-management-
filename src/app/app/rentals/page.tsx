import { redirect } from "next/navigation";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import { RentalOverview } from "@/components/app/rental-overview";
import { localizedTitle } from "@/components/auth/page-title";
export const dynamic = "force-dynamic";
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "My rentals", "es-MX": "Mis rentas" }, searchParams);
}

export default async function RentalsPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const [workspace, params] = await Promise.all([getRentalWorkspace(), searchParams]);
  if (workspace.mode === "unavailable") redirect("/app");
  return <RentalOverview workspace={workspace} locale={authEntryLocale(params.lang)} />;
}
