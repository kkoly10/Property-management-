import Link from "next/link";
import type { getAssistedPossessionPropertyDetail } from "@/lib/data/assisted-implementation";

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

export const assistedImplementationPath = "/settings/assisted-implementation";

export function possessionRecoveryHref(propertyId: string, importJobId?: string, after?: string) {
  const search = new URLSearchParams({ possessionProperty: propertyId });
  if (importJobId !== undefined) search.set("importJob", importJobId);
  if (after !== undefined) search.set("possessionAfter", after);
  return `${assistedImplementationPath}?${search}#scheduled-possession`;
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
                <h4 className="break-words text-sm font-medium">Unit {item.unitCode}</h4>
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
