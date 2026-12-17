import { Check, Circle } from "lucide-react";
import { maintenanceStatuses } from "@/lib/operations/resident-maintenance-copy";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { cn } from "@/lib/utils";

const steps = ["submitted", "reviewed", "scheduled", "being_repaired", "waiting_for_confirmation", "completed"] as const;

const progressCopy = {
  "en-US": {
    closed: "The property team closed this request.",
    canceled: "Request canceled",
    inactive: "The request is no longer moving through the maintenance workflow.",
    update: "Status update",
    progress: "Maintenance request progress",
    confirmation: "Confirmation",
  },
  "es-MX": {
    closed: "El equipo de la propiedad cerró esta solicitud.",
    canceled: "Solicitud cancelada",
    inactive: "La solicitud ya no está en trámite.",
    update: "Actualización del estado",
    progress: "Avance de la solicitud de mantenimiento",
    confirmation: "Confirmación",
  },
};

export function LivingRequestProgress({
  status,
  className,
  locale = "en-US",
}: {
  status: string;
  className?: string;
  locale?: AuthEntryLocale;
}) {
  const copy = progressCopy[locale];
  if (status === "closed") {
    return (
      <div className={cn("rounded-xl border bg-card px-4 py-3", className)}>
        <p className="text-sm font-semibold">{copy.closed}</p>
      </div>
    );
  }

  if (status === "canceled") {
    return (
      <div className={cn("rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3", className)}>
        <p className="text-sm font-semibold text-destructive">{copy.canceled}</p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{copy.inactive}</p>
      </div>
    );
  }

  const activeIndex = steps.findIndex((value) => value === status);
  if (activeIndex < 0) {
    return (
      <div className={cn("rounded-xl border bg-card px-4 py-3", className)}>
        <p className="text-sm font-semibold">{copy.update}</p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{status.replaceAll("_", " ")}</p>
      </div>
    );
  }

  return (
    <ol aria-label={copy.progress} className={cn("grid gap-0 overflow-hidden rounded-xl border bg-card sm:grid-cols-6", className)}>
      {steps.map((value, index) => {
        const complete = index < activeIndex;
        const active = index === activeIndex;
        return (
          <li
            key={value}
            aria-current={active ? "step" : undefined}
            className={cn(
              "relative grid grid-cols-[28px_minmax(0,1fr)] items-center gap-2 border-b px-3 py-3 text-xs last:border-b-0 sm:block sm:border-b-0 sm:border-l sm:px-3 sm:py-4 sm:first:border-l-0",
              active && "bg-[var(--brand-subtle)]",
            )}
          >
            <span
              className={cn(
                "flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-semibold sm:mx-auto",
                complete && "border-primary bg-primary text-primary-foreground",
                active && "border-primary text-primary",
                !complete && !active && "border-border-strong text-muted-foreground",
              )}
            >
              {complete ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : active ? <Circle aria-hidden="true" className="h-2.5 w-2.5 fill-current" /> : index + 1}
            </span>
            <span className={cn("font-medium sm:mt-2 sm:block sm:text-center", active ? "text-foreground" : "text-muted-foreground")}>{value === "waiting_for_confirmation" ? copy.confirmation : maintenanceStatuses[locale][value]}</span>
          </li>
        );
      })}
    </ol>
  );
}
