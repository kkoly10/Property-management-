import { ImageOff, ShieldCheck } from "lucide-react";
import type { MaintenanceRequestPhoto } from "@/lib/data/maintenance";
import { formatWorkOrderVisitTime } from "@/lib/operations/work-order-visits";

/**
 * The resident's photos on a request. Each thumbnail loads through the staff photo route, which signs a
 * one-minute link only for a scan-clean photo this person may read, so a photo still being checked is
 * shown as a placeholder rather than a broken image.
 */
export function RequestPhotos({ requestId, photos, timeZone }: {
  requestId: string; photos: MaintenanceRequestPhoto[] | null; timeZone?: string;
}) {
  if (photos === null) {
    return <p className="mt-4 text-sm text-muted-foreground">The resident&apos;s photos could not be loaded. Refresh the page to try again.</p>;
  }
  if (photos.length === 0) return null;
  return (
    <section aria-labelledby="request-photos-heading" className="mt-5">
      <h3 id="request-photos-heading" className="text-sm font-semibold">Photos from the resident</h3>
      <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {photos.map((photo, index) => {
          const name = `Photo ${index + 1}`;
          const uploaded = photo.uploadedAt ? formatWorkOrderVisitTime(photo.uploadedAt, timeZone) : null;
          const href = `/api/v1/maintenance-requests/${encodeURIComponent(requestId)}/photos/${encodeURIComponent(photo.documentId)}`;
          return (
            <li key={photo.documentId} className="overflow-hidden rounded-lg border bg-muted/30">
              {photo.availability === "available" ? (
                <a href={href} target="_blank" rel="noopener noreferrer" className="block focus-visible:outline-2 focus-visible:outline-offset-2">
                  {/* A private, short-lived signed link: the image optimizer cannot fetch it, so a plain img is correct here. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={href} alt={`${name} from the resident${uploaded ? `, sent ${uploaded}` : ""}`} loading="lazy"
                    className="aspect-square w-full object-cover" />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : (
                <div className="flex aspect-square w-full flex-col items-center justify-center gap-2 p-3 text-center text-xs text-muted-foreground">
                  {photo.availability === "checking"
                    ? <><ShieldCheck aria-hidden="true" className="h-5 w-5" />{name} is still being checked</>
                    : <><ImageOff aria-hidden="true" className="h-5 w-5" />{name} is not available</>}
                </div>
              )}
              {uploaded ? <p className="border-t px-2 py-1.5 text-xs text-muted-foreground">{uploaded}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
