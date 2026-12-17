export function ScheduledReservationStart({ startOn, endOn, localToday }: {
  startOn: string;
  endOn?: string | null;
  localToday: string;
}) {
  const windowEnded = endOn != null && endOn < localToday;
  const futureStart = endOn !== undefined && !windowEnded && startOn > localToday;

  return <div className="space-y-1 text-xs text-muted-foreground">
    <p>{futureStart ? "Scheduled start" : "Recorded reservation start"} {startOn}</p>
    {windowEnded ? <p>Scheduled start window ended {endOn}</p> : null}
  </div>;
}
