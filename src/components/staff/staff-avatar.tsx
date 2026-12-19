"use client";

import { useState } from "react";
import { UserRound } from "lucide-react";
import { cn } from "@/lib/utils";

const sizes = {
  sm: "h-8 w-8 text-xs",
  md: "h-10 w-10 text-sm",
  lg: "h-14 w-14 text-base",
  xl: "h-24 w-24 text-2xl",
} as const;

export function staffInitials(name: string | null | undefined) {
  const words = (name ?? "").replace(/[^\p{L}\p{N}\s.'-]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length || (name ?? "").includes("@")) return "";
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
}

/**
 * A staff member's photo once it has passed the malware scan, otherwise their initials. The image is
 * served by `/api/v1/staff/{membershipId}/photo`, which checks who is looking before it signs the file.
 */
export function StaffAvatar({ membershipId, name, hasPhoto, alt, size = "md", src, className }: {
  membershipId: string; name: string | null; hasPhoto: boolean; alt: string;
  size?: keyof typeof sizes; src?: string; className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const box = cn("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full", sizes[size], className);
  if ((hasPhoto || src) && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL behind a redirect; next/image cannot cache it
      <img src={src ?? `/api/v1/staff/${membershipId}/photo`} alt={alt} className={cn(box, "bg-muted object-cover")}
        onError={() => setFailed(true)} />
    );
  }
  const initials = staffInitials(name);
  return (
    <span role="img" aria-label={alt} className={cn(box, "bg-primary/10 font-semibold text-primary")}>
      {initials || <UserRound aria-hidden="true" className="h-1/2 w-1/2" />}
    </span>
  );
}
