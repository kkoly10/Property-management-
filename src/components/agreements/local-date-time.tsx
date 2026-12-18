"use client";

import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

/**
 * A moment shown in the viewer's own time zone, labelled with that zone (for example "Dec 20, 2026,
 * 5:00 PM EST"). The server cannot know the viewer's zone, so the first render shows UTC, labelled.
 */
export function LocalDateTime({ iso, locale }: { iso: string; locale: string }) {
  const local = useSyncExternalStore(noSubscription,
    () => new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso)),
    () => null);
  return <time dateTime={iso}>{local ?? `${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC`}</time>;
}
