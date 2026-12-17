import { z } from "zod";
import { onboardingTimeZone } from "@/lib/validation/onboarding";
import { spaceTypes, spaceAccess } from "@/lib/validation/homeowner-rental";

const text = (max: number) => z.string().trim().max(max);
const countryCode = z.enum(["US", "CA", "MX"]);

export const propertyDraftSchema = z.object({
  accountingBookId: z.uuid(),
  name: text(160),
  propertyType: z.enum(["single_family", "multifamily", "mixed_use", "student_housing", "other_residential"]),
  addressLine1: text(200),
  addressLine2: text(200),
  locality: text(120),
  subdivisionCode: text(20),
  postalCode: text(20),
  countryCode,
  timeZone: onboardingTimeZone,
}).partial();

export const rentalSetupFirstActions = ["existing_renter", "find_renter", "later"] as const;

export const rentalDraftSchema = z.object({
  propertyId: z.uuid().or(z.literal("")),
  bookId: z.uuid().or(z.literal("")),
  legalName: text(200),
  entityType: z.enum(["individual", "sole_proprietor", "company"]),
  propertyName: text(160),
  addressLine1: text(200),
  addressLine2: text(200),
  locality: text(100),
  subdivisionCode: text(100),
  postalCode: text(30),
  countryCode,
  timeZone: onboardingTimeZone.or(z.literal("")),
  spaceName: text(80),
  spaceType: z.enum(spaceTypes),
  bedrooms: text(8),
  bathrooms: text(8),
  entrance: z.enum(spaceAccess).or(z.literal("")),
  kitchen: z.enum(spaceAccess).or(z.literal("")),
  bathroom: z.enum(spaceAccess).or(z.literal("")),
  laundry: z.enum(spaceAccess).or(z.literal("")),
  utilitiesNotes: text(500),
  parkingNotes: text(500),
  firstAction: z.enum([...rentalSetupFirstActions, ""]),
}).partial();

export const inventorySetupContextSchema = z.object({
  organizationId: z.uuid(),
  revision: z.coerce.number().int().nonnegative().max(2147483646),
  idempotencyKey: z.uuid(),
});

export type PropertySetupDraft = z.infer<typeof propertyDraftSchema>;
export type RentalSetupDraft = z.infer<typeof rentalDraftSchema>;
