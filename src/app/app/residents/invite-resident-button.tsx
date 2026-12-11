"use client";

import { RelationshipInvitationButton, type RelationshipInvitationButtonProps } from "@/components/app/relationship-invitation-button";

type Props = Omit<RelationshipInvitationButtonProps, "relationshipType" | "relationshipId"> & { personId: string };

export function InviteResidentButton({ personId, ...props }: Props) {
  return <RelationshipInvitationButton {...props} relationshipType="resident_person" relationshipId={personId} />;
}
