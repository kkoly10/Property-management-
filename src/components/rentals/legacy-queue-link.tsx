"use client";

import { useEffect } from "react";

export function LegacyRentalQueueLink({ prefix }: { prefix: "inquiry" | "tour" | "application" }) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("ref")) return;
    const anchor = url.hash.match(/^#(inquiry|tour|application)-((?:INQ|TOUR|APP)-[A-F0-9]{12})$/);
    if (anchor?.[1] !== prefix || document.getElementById(url.hash.slice(1))) return;
    url.search = new URLSearchParams({ ref: anchor[2] }).toString();
    window.location.replace(url);
  }, [prefix]);

  return null;
}
