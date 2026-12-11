"use client";

import { RelationshipInvitationButton, type RelationshipInvitationButtonProps } from "@/components/app/relationship-invitation-button";

type Props = Omit<RelationshipInvitationButtonProps, "relationshipType" | "relationshipId"> & { ownerEntityId: string };

export function InviteOwnerButton({ ownerEntityId, ...props }: Props) {
  return <RelationshipInvitationButton {...props} relationshipType="owner_entity" relationshipId={ownerEntityId} />;
}
