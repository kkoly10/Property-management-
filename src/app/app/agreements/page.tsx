import { AgreementList } from "@/components/agreements/agreement-pages";
import { queueCursorId } from "@/lib/data/queue-cursor";

export const dynamic = "force-dynamic";

export default async function OperatorAgreementsPage({ searchParams }: { searchParams?: Promise<{ view?: string; after?: string }> }) {
  const query = await searchParams;
  const view = query?.view === "history" ? "history" : "open";
  return <AgreementList surface="operator" input={{ view, afterId: queueCursorId(query?.after, view) }} />;
}
