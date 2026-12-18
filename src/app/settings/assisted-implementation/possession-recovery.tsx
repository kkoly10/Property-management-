import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import type { getAssistedPossessionPropertyDetail, getAssistedPossessionReceipt } from "@/lib/data/assisted-implementation";
import { possessionRecoveryHref } from "./possession-navigation";
import { unitLabel } from "@/lib/format/home-label";

const tenancyStatus = {
  scheduled: "Scheduled",
  active: "Active",
  notice_given: "Notice given",
  move_out_in_progress: "Move-out in progress",
  closed: "Closed",
};

const handoverStatus = {
  unplanned: "No handover recorded",
  planned: "Handover planned",
  no_show: "No-show recorded",
  handed_over: "Handover confirmed",
};

export function PossessionStageReceipt({ receipt }: {
  receipt: NonNullable<Awaited<ReturnType<typeof getAssistedPossessionReceipt>>>;
}) {
  return (
    <Card><CardContent className="space-y-4 pt-6">
      <p className="font-medium">{receipt.state === "released" ? "Possession hold released" : "Possession hold recorded"}</p>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt>Receipt ID</dt><dd className="break-all font-mono text-xs">{receipt.stageActionId}</dd></div>
        <div><dt>Property reference</dt><dd className="break-all font-mono text-xs">{receipt.propertyId}</dd></div>
        <div><dt>Cutover review ID</dt><dd className="break-all font-mono text-xs">{receipt.reviewId}</dd></div>
        <div><dt>Recorded proof SHA-256</dt><dd className="break-all font-mono text-xs">{receipt.proofHash}</dd></div>
        <div><dt>Stage version</dt><dd>{receipt.version}</dd></div>
        <div><dt>Tenancies in the recorded stage</dt><dd>{receipt.tenancies}</dd></div>
        <div><dt>Recorded at (UTC)</dt><dd><time dateTime={receipt.recordedAt}>{new Date(receipt.recordedAt).toISOString()}</time></dd></div>
      </dl>
      <Link className="block text-sm underline" href={`/app/imports/${receipt.importJobId}`}>View this import</Link>
    </CardContent></Card>
  );
}

export function PossessionRecovery({ detail, propertyId, importJobId, after }: {
  detail: Awaited<ReturnType<typeof getAssistedPossessionPropertyDetail>>;
  propertyId: string;
  importJobId: string;
  after?: string;
}) {
  if (detail.mode === "unavailable") return <p role="status" className="text-sm">Imported tenancy details are unavailable.</p>;
  if (detail.mode === "invalid_cursor") return (
    <p role="status" className="text-sm">
      This page of tenancies is no longer available. {" "}
      <Link className="underline" href={possessionRecoveryHref(propertyId, importJobId)}>Return to first tenancies</Link>
    </p>
  );

  return (
    <div className="space-y-2">
      {detail.items.length === 0 ? <p className="text-sm">No imported tenancies on this page.</p> : (
        <ul className="divide-y rounded-md border px-3">
          {detail.items.map((item) => {
            const tenancyPath = `/app/tenancies/${item.tenancyId}`;
            return (
              <li className="space-y-1 py-2" key={item.tenancyId}>
                <h4 className="break-words text-sm font-medium">{unitLabel(item.unitCode)}</h4>
                <p className="text-sm">
                  {tenancyStatus[item.status]} · Recorded start <time dateTime={item.startsOn}>{item.startsOn}</time>
                  {item.stage === "held" ? " · Hold recorded" : null}
                </p>
                <p className="text-sm">{item.cleanAgreement ? "Clean signed agreement filed" : "Signed agreement needs review"} · {handoverStatus[item.handover]}</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  <Link className="underline" href={`${tenancyPath}/move-in`}>Review agreement and handover</Link>
                  <Link className="underline" href={`${tenancyPath}/closeout#tenancy-accounting`}>Review tenancy accounting</Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-x-4 text-sm">
        {after ? <Link className="underline" href={possessionRecoveryHref(propertyId, importJobId)}>First tenancies</Link> : null}
        {detail.nextId ? <Link className="underline" rel="next" href={possessionRecoveryHref(propertyId, importJobId, detail.nextId)}>Next tenancies</Link> : null}
      </div>
    </div>
  );
}
