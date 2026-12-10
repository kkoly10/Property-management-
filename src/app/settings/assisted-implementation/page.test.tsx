import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getAssistedWorkspaceCase: vi.fn(), getAssistedCutoverReview: vi.fn(), getAssistedPossessionStages: vi.fn(),
  getAssistedImportStage: vi.fn(), getAssistedPossessionPropertyDetail: vi.fn(),
}));
const context = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/assisted-implementation", () => api);
vi.mock("@/lib/data/imports", () => ({ getImportJobDetail: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("./actions", () => ({}));

import AssistedImplementationPage from "./page";

const [org, job, alternateJob, property, alternateProperty, tenancy, assessment, source, version, report] = Array.from({ length: 10 },
  (_, i) => `ab000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const path = "/settings/assisted-implementation";
const cutoff = "2026-12-10T08:00:00+00:00";
const validationHash = "a".repeat(64);
const sourceSha256 = "b".repeat(64);
const proofHash = "c".repeat(64);

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active: { organizationId: org, displayName: "Recovery fixture" } });
  api.getAssistedWorkspaceCase.mockResolvedValue({ mode: "ready", workspaceCase: {
    assessmentId: assessment, acceptingValidation: true, latestValidation: { importJobId: job, current: true },
  } });
  api.getAssistedCutoverReview.mockResolvedValue({ latestReview: { current: true, recordedAt: cutoff }, proof: {
    importJobId: job, committedAt: cutoff, properties: 2, units: 2, tenancies: 2, scheduledTenancies: 2, cleanAgreements: 1,
    openingBalances: 1, reversedOpeningBalances: 0, sourceDocumentId: source, sourceVersionId: version, reportDocumentId: report,
    validationHash, sourceSha256, proofHash,
  } });
  api.getAssistedPossessionStages.mockResolvedValue([
    { propertyId: property, propertyName: "Held property", tenancies: 1, scheduled: 1, cleanAgreements: 0, state: "held" },
    { propertyId: alternateProperty, propertyName: "Ordinary property", tenancies: 1, scheduled: 0, cleanAgreements: 1, state: null },
  ]);
});
afterEach(cleanup);

it("shows the exact proof and only reads recovery details for the current validation's selected property", async () => {
  api.getAssistedPossessionPropertyDetail.mockResolvedValue({ mode: "ready", nextId: tenancy, items: [{
    tenancyId: tenancy, unitCode: "12B", status: "scheduled", startsOn: "2026-12-20", stage: "held", cleanAgreement: false, handover: "no_show",
  }] });
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({ importJob: alternateJob, possessionProperty: property }) }));
  expect(api.getAssistedPossessionPropertyDetail).toHaveBeenCalledExactlyOnceWith(org, job, property, undefined);
  expect(screen.getByText(validationHash)).toBeInTheDocument();
  expect(screen.getByText(sourceSha256)).toBeInTheDocument();
  expect(screen.getByText(proofHash)).toBeInTheDocument();
  expect(screen.getByText("1 original postings verified · 0 later reversed")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Download exact source file" })).toHaveAttribute("href", `/api/v1/documents/${source}/download?versionId=${version}`);
  const held = within(screen.getByRole("heading", { name: "Held property" }).closest("li")!);
  const ordinary = within(screen.getByRole("heading", { name: "Ordinary property" }).closest("li")!);
  expect(held.getByRole("heading", { name: "Unit 12B" })).toBeVisible();
  expect(held.getByText("Signed agreement needs review · No-show recorded")).toBeVisible();
  expect(held.getByRole("link", { name: "Review agreement and handover" })).toHaveAttribute("href", `/app/tenancies/${tenancy}/move-in`);
  expect(held.getByRole("link", { name: "Review tenancy accounting" })).toHaveAttribute("href", `/app/tenancies/${tenancy}/closeout#tenancy-accounting`);
  expect(held.getByRole("link", { name: "Next tenancies" })).toHaveAttribute("href", `${path}?possessionProperty=${property}&importJob=${alternateJob}&possessionAfter=${tenancy}#scheduled-possession`);
  expect(ordinary.queryByRole("link", { name: "Review agreement and handover" })).not.toBeInTheDocument();
  expect(ordinary.getByRole("link", { name: "Review imported tenancies" })).toHaveAttribute("href", `${path}?possessionProperty=${alternateProperty}&importJob=${alternateJob}#scheduled-possession`);
});

it("keeps the exact property recovery link available when the current proof or cursor has changed", async () => {
  api.getAssistedCutoverReview.mockResolvedValue({ proof: null, latestReview: { current: false, recordedAt: cutoff } });
  api.getAssistedPossessionPropertyDetail.mockResolvedValue({ mode: "invalid_cursor" });
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({ possessionProperty: property, possessionAfter: tenancy }) }));
  expect(api.getAssistedPossessionPropertyDetail).toHaveBeenCalledExactlyOnceWith(org, job, property, tenancy);
  expect(screen.getByText(/Historical cutover review/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Return to first tenancies" })).toHaveAttribute("href", `${path}?possessionProperty=${property}#scheduled-possession`);
});

it("preserves the selected recovery page through owner MFA without reading detail or proof first", async () => {
  api.getAssistedWorkspaceCase.mockResolvedValue({ mode: "mfa" });
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({ possessionProperty: property, possessionAfter: tenancy }) }));
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
  const returnTo = encodeURIComponent(`${path}?possessionProperty=${property}&possessionAfter=${tenancy}#scheduled-possession`);
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", `/settings/security/mfa?returnTo=${returnTo}`);
});
