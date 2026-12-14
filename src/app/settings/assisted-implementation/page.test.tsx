import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getAssistedWorkspaceCase: vi.fn(), getAssistedCutoverReview: vi.fn(), getAssistedPossessionPropertyPage: vi.fn(),
  getAssistedImportStage: vi.fn(), getAssistedPossessionPropertyDetail: vi.fn(),
  getAssistedStageActorId: vi.fn(), getAssistedPossessionReceipt: vi.fn(),
}));
const context = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/assisted-implementation", () => api);
vi.mock("@/lib/data/imports", () => ({ getImportJobDetail: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./actions", () => ({ saveAssistedPossessionStage: vi.fn(), saveAssistedImplementation: vi.fn(), saveAssistedImportStage: vi.fn() }));

import AssistedImplementationPage from "./page";

const [org, job, alternateJob, property, alternateProperty, tenancy, assessment, source, version, report,
  receipt, review, earlierReceipt, earlierTenancy, actorId] = Array.from({ length: 15 },
  (_, i) => `ab000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const path = "/settings/assisted-implementation";
const cutoff = "2026-12-10T08:00:00+00:00";
const validationHash = "a".repeat(64);
const sourceSha256 = "b".repeat(64);
const proofHash = "c".repeat(64);
const historicalHash = "d".repeat(64);
const proof = {
  importJobId: job, validationReceiptId: receipt, committedAt: cutoff, properties: 2, units: 2, tenancies: 2,
  scheduledTenancies: 2, cleanAgreements: 1, openingBalances: 1, reversedOpeningBalances: 0,
  sourceDocumentId: source, sourceVersionId: version, reportDocumentId: report, validationHash, sourceSha256, proofHash,
};
const latestReview = { reviewId: review, current: true, recordedAt: cutoff, proofHash };
const historicalReview = { ...latestReview, current: false, proofHash: historicalHash };
const heldStage: { propertyId: string; propertyName: string; tenancies: number; scheduled: number; cleanAgreements: number; state: string | null; version: number } = { propertyId: property, propertyName: "Held property", tenancies: 1, scheduled: 1, cleanAgreements: 0, state: "held", version: 1 };
function stagePage(items: (typeof heldStage)[], options: { nextId?: string; selected?: typeof heldStage } = {}) {
  return async (_org: string, _job: string, _receipt: string, _after?: string, selectedId?: string) => ({
    mode: "ready", items, selected: options.selected ?? items.find((stage) => stage.propertyId === selectedId) ?? null,
    nextId: options.nextId ?? null,
  });
}
const recoveryPath = (importJob: string) => `${path}?possessionProperty=${property}&importJob=${importJob}#scheduled-possession`;
const readPage = async (href: string) => {
  const url = new URL(href, "https://crecy.invalid");
  render(await AssistedImplementationPage({ searchParams: Promise.resolve(Object.fromEntries(url.searchParams)) }));
};

beforeEach(() => {
  vi.resetAllMocks();
  context.mockResolvedValue({ state: "active", active: { organizationId: org, displayName: "Recovery fixture" } });
  api.getAssistedStageActorId.mockResolvedValue(actorId);
  api.getAssistedWorkspaceCase.mockResolvedValue({ mode: "ready", workspaceCase: {
    assessmentId: assessment, acceptingValidation: true, latestValidation: { importJobId: job, receiptId: receipt, current: true },
  } });
  api.getAssistedCutoverReview.mockResolvedValue({ latestReview, proof });
  api.getAssistedPossessionPropertyPage.mockImplementation(stagePage([
    heldStage,
    { propertyId: alternateProperty, propertyName: "Ordinary property", tenancies: 1, scheduled: 0, cleanAgreements: 1, state: null, version: 0 },
  ]));
});
afterEach(cleanup);

it("shows the exact proof and only reads recovery details for the current validation's selected property", async () => {
  api.getAssistedPossessionPropertyDetail.mockResolvedValue({ mode: "ready", nextId: tenancy, items: [{
    tenancyId: tenancy, unitCode: "12B", status: "scheduled", startsOn: "2026-12-20", stage: "held", cleanAgreement: false, handover: "no_show",
  }] });
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({ importJob: job.toUpperCase(), possessionProperty: property.toUpperCase() }) }));
  expect(api.getAssistedPossessionPropertyDetail).toHaveBeenCalledExactlyOnceWith(org, job, property, undefined);
  expect(screen.getByText(validationHash)).toBeInTheDocument();
  expect(screen.getByText(sourceSha256)).toBeInTheDocument();
  expect(screen.getByText(proofHash)).toBeInTheDocument();
  expect(screen.queryByText("Recorded cutover receipt")).not.toBeInTheDocument();
  expect(screen.getByText("1 original postings verified · 0 later reversed")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Download exact source file" })).toHaveAttribute("href", `/api/v1/documents/${source}/download?versionId=${version}`);
  const held = within(screen.getByRole("heading", { name: "Held property" }).closest("li")!);
  const ordinary = within(screen.getByRole("heading", { name: "Ordinary property" }).closest("li")!);
  expect(held.getByRole("heading", { name: "Unit 12B" })).toBeVisible();
  expect(held.getByText("Signed agreement needs review · No-show recorded")).toBeVisible();
  expect(held.getByRole("link", { name: "Review agreement and handover" })).toHaveAttribute("href", `/app/tenancies/${tenancy}/move-in`);
  expect(held.getByRole("link", { name: "Review tenancy accounting" })).toHaveAttribute("href", `/app/tenancies/${tenancy}/closeout#tenancy-accounting`);
  expect(held.getByRole("link", { name: "Next tenancies" })).toHaveAttribute("href", `${path}?possessionProperty=${property}&importJob=${job}&possessionAfter=${tenancy}#scheduled-possession`);
  expect(ordinary.queryByRole("link", { name: "Review agreement and handover" })).not.toBeInTheDocument();
  expect(ordinary.getByRole("link", { name: "Review imported tenancies" })).toHaveAttribute("href", `${path}?possessionProperty=${alternateProperty}&importJob=${job}#scheduled-possession`);
});

it("keeps the exact property recovery link available when the current proof or cursor has changed", async () => {
  api.getAssistedCutoverReview.mockResolvedValue({ proof: null, latestReview: historicalReview });
  api.getAssistedPossessionPropertyPage.mockImplementation(stagePage([{ ...heldStage, cleanAgreements: 1 }]));
  api.getAssistedPossessionPropertyDetail.mockResolvedValue({ mode: "invalid_cursor" });
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({ possessionProperty: property, possessionAfter: tenancy }) }));
  expect(api.getAssistedPossessionPropertyDetail).toHaveBeenCalledExactlyOnceWith(org, job, property, tenancy);
  expect(screen.getByText(/Historical cutover review/)).toBeVisible();
  const recorded = within(screen.getByText("Recorded cutover receipt").closest("details")!);
  expect(recorded.getByText(review, { exact: true })).toBeInTheDocument();
  expect(recorded.getByText(historicalHash, { exact: true })).toBeInTheDocument();
  expect(screen.queryByText("Exact import evidence")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Download exact source file" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Record cutover review" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Release possession hold" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Return to first tenancies" })).toHaveAttribute("href", recoveryPath(job));
});

it("keeps a historical review receipt distinct from the current proof and release gate", async () => {
  api.getAssistedCutoverReview.mockResolvedValue({ proof, latestReview: historicalReview });
  api.getAssistedPossessionPropertyPage.mockImplementation(stagePage([{ ...heldStage, cleanAgreements: 1 }]));
  await readPage(recoveryPath(job));

  const recorded = within(screen.getByText("Recorded cutover receipt").closest("details")!);
  const current = within(screen.getByText("Exact import evidence").closest("details")!);
  expect(recorded.getByText(review, { exact: true })).toBeInTheDocument();
  expect(recorded.getByText(historicalHash, { exact: true })).toBeInTheDocument();
  expect(recorded.queryByText(proofHash, { exact: true })).not.toBeInTheDocument();
  expect(current.getByText(proofHash, { exact: true })).toBeInTheDocument();
  expect(current.queryByText(historicalHash, { exact: true })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Record cutover review" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Release possession hold" })).not.toBeInTheDocument();
});

it("only reads the exact saved cancellation receipt even when another import has a current cutover", async () => {
  api.getAssistedImportStage.mockResolvedValueOnce({ importStatus: "canceled", proof: null, latest: {
    actionId: earlierReceipt, state: "canceled", current: false, version: 2, proofHash: historicalHash, recordedAt: cutoff,
  } });
  await readPage(`${path}?stageReceipt=${alternateJob.toUpperCase()}&importJob=${job}&possessionProperty=${property}&lang=es-MX`);
  expect(api.getAssistedImportStage).toHaveBeenCalledExactlyOnceWith(org, alternateJob);
  expect(screen.getByRole("heading", { name: "Comprobante de importación en revisión cancelada" })).toBeVisible();
  expect(screen.getByText(earlierReceipt, { exact: true })).toBeVisible();
  expect(screen.getByText(historicalHash, { exact: true })).toBeVisible();
  expect(screen.getByText("2026-12-10T08:00:00.000Z")).toHaveAttribute("datetime", cutoff);
  expect(screen.getByRole("link", { name: "Volver a esta importación" })).toHaveAttribute("href", `/app/imports/${alternateJob}?lang=es-MX`);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(api.getAssistedStageActorId).not.toHaveBeenCalled();
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
  expect(api.getAssistedPossessionPropertyPage).not.toHaveBeenCalled();
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
});

it.each([undefined, { importStatus: "canceled", proof: null, latest: null }, {
  importStatus: "ready", proof: null,
  latest: { actionId: earlierReceipt, state: "held", current: false, version: 2, proofHash: historicalHash, recordedAt: cutoff },
}])("does not substitute current workspace evidence when the exact cancellation receipt is unavailable", async (stage) => {
  api.getAssistedImportStage.mockResolvedValueOnce(stage);
  await readPage(`${path}?stageReceipt=${alternateJob}&importJob=${job}`);
  expect(screen.getByText("This staged import receipt is unavailable")).toBeVisible();
  expect(screen.queryByText(earlierReceipt, { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Return to this import" })).not.toBeInTheDocument();
  expect(api.getAssistedImportStage).toHaveBeenCalledExactlyOnceWith(org, alternateJob);
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
});

it("keeps a malformed stage receipt link unavailable instead of reading the current import", async () => {
  await readPage(`${path}?stageReceipt=bad-id&importJob=${job}`);
  expect(screen.getByText("This staged import receipt is unavailable")).toBeVisible();
  expect(api.getAssistedImportStage).not.toHaveBeenCalled();
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
});

it("carries the exact receipt through MFA and withholds all receipt reads from an unverified or unauthorized owner", async () => {
  const href = `${path}?stageReceipt=${alternateJob}&lang=es-MX`;
  api.getAssistedWorkspaceCase.mockResolvedValueOnce({ mode: "mfa" }).mockResolvedValueOnce({ mode: "forbidden" });
  await readPage(href);
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", `/settings/security/mfa?returnTo=${encodeURIComponent(href)}`);
  cleanup();
  await readPage(href);
  expect(screen.getByText("Workspace ownership required")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Volver a esta importación" })).not.toBeInTheDocument();
  expect(api.getAssistedImportStage).not.toHaveBeenCalled();
});

it("carries a valid recovery cursor only on the selected property's form", async () => {
  api.getAssistedPossessionPropertyPage.mockImplementation(stagePage([
    { ...heldStage, cleanAgreements: 1 },
    { ...heldStage, propertyId: alternateProperty, propertyName: "Ordinary property", state: null, version: 0 },
  ]));
  api.getAssistedPossessionPropertyDetail.mockResolvedValue({ mode: "ready", nextId: null, items: [] });
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({
    importJob: job, possessionProperty: property, possessionAfter: tenancy,
  }) }));
  const release = screen.getByRole("button", { name: "Release possession hold" }).closest("form");
  const hold = screen.getByRole("button", { name: "Hold scheduled possession" }).closest("form");
  expect(release?.querySelector('input[name="possessionAfter"]')).toHaveValue(tenancy);
  expect(release?.querySelector('input[name="expectedActorId"]')).toHaveValue(actorId);
  expect(hold?.querySelector('input[name="possessionAfter"]')).toBeNull();
});

it("keeps the exact review readable and withholds stage actions when the session actor cannot be verified", async () => {
  api.getAssistedStageActorId.mockResolvedValueOnce(null);
  api.getAssistedPossessionPropertyPage.mockImplementation(stagePage([{ ...heldStage, cleanAgreements: 1 }]));
  await readPage(recoveryPath(job));
  expect(screen.getByText("Sign in again to record import or possession stages.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Held property" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Download exact source file" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Release possession hold" })).not.toBeInTheDocument();
});

it("keeps a stale link from switching to a later import that reused the same property", async () => {
  api.getAssistedWorkspaceCase.mockResolvedValueOnce({ mode: "ready", workspaceCase: {
    assessmentId: assessment, acceptingValidation: true,
    latestValidation: { importJobId: alternateJob, receiptId: earlierReceipt, current: true },
  } });
  api.getAssistedCutoverReview.mockResolvedValueOnce({ latestReview,
    proof: { ...proof, importJobId: alternateJob, validationReceiptId: earlierReceipt },
  });
  api.getAssistedPossessionPropertyPage.mockImplementationOnce(stagePage([{ ...heldStage, state: "released", cleanAgreements: 1 }]))
    .mockImplementation(stagePage([{ ...heldStage, cleanAgreements: 1 }]));
  api.getAssistedPossessionPropertyDetail.mockImplementation(async (_organizationId, requestedJob) => {
    const earlier = requestedJob === alternateJob;
    return { mode: "ready", nextId: null, items: [{ tenancyId: earlier ? earlierTenancy : tenancy,
      unitCode: earlier ? "4A" : "12B", status: "scheduled", startsOn: "2026-12-20",
      stage: earlier ? "released" : "held", cleanAgreement: true, handover: "planned" }] };
  });

  await readPage(recoveryPath(alternateJob));
  expect(screen.getByRole("heading", { name: "Unit 4A" })).toBeVisible();
  expect(screen.getByText(/Hold released.*1 of 1 scheduled/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Review agreement and handover" })).toHaveAttribute("href", `/app/tenancies/${earlierTenancy}/move-in`);
  expect(api.getAssistedPossessionPropertyDetail).toHaveBeenCalledExactlyOnceWith(org, alternateJob, property, undefined);
  cleanup();
  api.getAssistedPossessionPropertyDetail.mockClear();
  api.getAssistedPossessionPropertyPage.mockClear();
  api.getAssistedCutoverReview.mockClear();
  api.getAssistedImportStage.mockClear();

  await readPage(recoveryPath(alternateJob));
  expect(screen.getByText("This scheduled possession link is unavailable")).toBeVisible();
  expect(screen.queryByRole("heading", { name: /^Unit / })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Release possession hold" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Download exact source file" })).not.toBeInTheDocument();
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
  expect(api.getAssistedPossessionPropertyPage).not.toHaveBeenCalled();
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
  expect(api.getAssistedImportStage).not.toHaveBeenCalled();
  const currentHref = screen.getByRole("link", { name: "Review the current import" }).getAttribute("href");
  expect(currentHref).toBe(recoveryPath(job));
  cleanup();

  await readPage(currentHref!);
  expect(screen.getByRole("heading", { name: "Unit 12B" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Unit 4A" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Review agreement and handover" })).toHaveAttribute("href", `/app/tenancies/${tenancy}/move-in`);
  const release = screen.getByRole("button", { name: "Release possession hold" }).closest("form")!;
  expect(release.querySelector('input[name="importJobId"]')).toHaveValue(job);
  expect(api.getAssistedPossessionPropertyDetail).toHaveBeenCalledExactlyOnceWith(org, job, property, undefined);
});

it("opens only the saved earlier possession receipt after the workspace moves to another import", async () => {
  const saved = { organizationId: org, importJobId: alternateJob, propertyId: property, stageActionId: earlierReceipt,
    reviewId: review, proofHash: historicalHash, state: "released", version: 2, tenancies: 2, recordedAt: cutoff };
  api.getAssistedPossessionReceipt.mockResolvedValue(saved);
  await readPage(recoveryPath(alternateJob));
  const receiptHref = `${path}?possessionReceipt=${property}&importJob=${alternateJob}`;
  expect(screen.getByRole("link", { name: "View recorded possession receipt" })).toHaveAttribute("href", receiptHref);
  expect(screen.getByRole("link", { name: "Review the current import" })).toHaveAttribute("href", recoveryPath(job));
  expect(screen.queryByText(earlierReceipt, { exact: true })).not.toBeInTheDocument();
  cleanup();

  await readPage(receiptHref);
  expect(screen.getByRole("heading", { name: "Recorded possession receipt" })).toBeVisible();
  expect(screen.getByText("Possession hold released")).toBeVisible();
  for (const value of [earlierReceipt, review, historicalHash]) {
    expect(screen.getByText(value, { exact: true })).toBeVisible();
  }
  expect(screen.getByRole("link", { name: "View this import" })).toHaveAttribute("href", `/app/imports/${alternateJob}`);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(api.getAssistedPossessionReceipt.mock.calls).toEqual([[org, alternateJob, property], [org, alternateJob, property]]);
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
  expect(api.getAssistedPossessionPropertyPage).not.toHaveBeenCalled();
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
});

it.each([
  `possessionReceipt=invalid&importJob=${alternateJob}`,
  `possessionReceipt=${property}`,
  `possessionReceipt=${property}&importJob=${alternateJob}&possessionProperty=${property}`,
])("keeps an invalid or mixed possession receipt request out of the current cohort", async (query) => {
  await readPage(`${path}?${query}`);
  expect(screen.getByText("This possession receipt is unavailable")).toBeVisible();
  expect(api.getAssistedPossessionReceipt).not.toHaveBeenCalled();
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
});

it("carries the exact possession receipt through MFA without reading it", async () => {
  api.getAssistedWorkspaceCase.mockResolvedValueOnce({ mode: "mfa" });
  const href = `${path}?possessionReceipt=${property}&importJob=${alternateJob}`;
  await readPage(href);
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href",
    `/settings/security/mfa?returnTo=${encodeURIComponent(href)}`);
  expect(api.getAssistedPossessionReceipt).not.toHaveBeenCalled();
});

it.each([
  { importJobId: alternateJob, validationReceiptId: earlierReceipt },
  { importJobId: job, validationReceiptId: earlierReceipt },
])("withholds possession actions when proof and the case snapshot differ ($importJobId)", async (otherProof) => {
  api.getAssistedPossessionPropertyPage.mockImplementation(stagePage([{ ...heldStage, cleanAgreements: 1 }]));
  api.getAssistedCutoverReview.mockResolvedValue({ latestReview, proof: { ...proof, ...otherProof } });
  await readPage(recoveryPath(job));
  expect(screen.getByRole("heading", { name: "Held property" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Release possession hold" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Download exact source file" })).not.toBeInTheDocument();
});

it("keeps a malformed cursor from falling back to the first property page", async () => {
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({
    importJob: job, possessionProperty: property, possessionAfter: "invalid",
  }) }));
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Return to first tenancies" })).toHaveAttribute("href", recoveryPath(job));
});

it("preserves the selected recovery page through owner MFA without reading detail or proof first", async () => {
  api.getAssistedWorkspaceCase.mockResolvedValue({ mode: "mfa" });
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({ possessionProperty: property, possessionAfter: tenancy }) }));
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
  const returnTo = encodeURIComponent(`${path}?possessionProperty=${property}&possessionAfter=${tenancy}#scheduled-possession`);
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", `/settings/security/mfa?returnTo=${returnTo}`);
});

it("keeps an explicit invalid import invalid after MFA", async () => {
  api.getAssistedWorkspaceCase.mockResolvedValueOnce({ mode: "mfa" });
  render(await AssistedImplementationPage({ searchParams: Promise.resolve({ possessionProperty: property, importJob: [job, alternateJob] }) }));
  const returnTo = new URL(screen.getByRole("link", { name: "Continue to security check" }).getAttribute("href")!,
    "https://crecy.invalid").searchParams.get("returnTo")!;
  expect(returnTo).toBe(`${path}?possessionProperty=${property}&importJob=#scheduled-possession`);
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
  cleanup();

  await readPage(returnTo);
  expect(screen.getByText("This scheduled possession link is unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Review the current import" })).toHaveAttribute("href", recoveryPath(job));
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
});

it("opens an off-page property with the current receipt and preserves the exact property's release form", async () => {
  const firstPage = Array.from({ length: 25 }, (_, index) => ({
    ...heldStage, propertyId: `cd000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    propertyName: `Twin property ${index + 1}`, scheduled: 0, state: null, version: 0,
  }));
  const last = firstPage.at(-1)!;
  const offPage = { ...heldStage, cleanAgreements: 1 };
  api.getAssistedPossessionPropertyPage.mockImplementationOnce(stagePage(firstPage, { nextId: last.propertyId }))
    .mockImplementationOnce(stagePage([offPage]))
    .mockImplementationOnce(stagePage(firstPage, { nextId: last.propertyId, selected: offPage }));
  api.getAssistedPossessionPropertyDetail.mockResolvedValue({ mode: "ready", nextId: null, items: [{
    tenancyId: tenancy, unitCode: "12B", status: "scheduled", startsOn: "2026-12-20", stage: "held", cleanAgreement: true, handover: "planned",
  }] });

  await readPage(path);
  const next = screen.getByRole("link", { name: "Next properties" }).getAttribute("href")!;
  expect(next).toBe(`${path}?importJob=${job}&possessionPropertyAfter=${last.propertyId}#scheduled-possession`);
  expect(screen.getAllByRole("heading", { name: /^Twin property/ })).toHaveLength(25);
  expect(screen.queryByRole("heading", { name: offPage.propertyName })).not.toBeInTheDocument();
  cleanup();

  await readPage(next);
  expect(api.getAssistedPossessionPropertyPage).toHaveBeenLastCalledWith(org, job, receipt, last.propertyId, undefined);
  const selectedHref = screen.getByRole("link", { name: "Review imported tenancies" }).getAttribute("href")!;
  expect(selectedHref).toBe(recoveryPath(job));
  expect(screen.getByRole("link", { name: "First properties" })).toHaveAttribute("href", `${path}?importJob=${job}#scheduled-possession`);
  cleanup();

  await readPage(selectedHref);
  expect(api.getAssistedPossessionPropertyPage).toHaveBeenLastCalledWith(org, job, receipt, undefined, property);
  expect(screen.getByRole("heading", { name: "Unit 12B" })).toBeVisible();
  const release = screen.getByRole("button", { name: "Release possession hold" }).closest("form")!;
  expect(release.querySelector('input[name="propertyId"]')).toHaveValue(property);
  expect(release.querySelector('input[name="importJobId"]')).toHaveValue(job);
  expect(release.querySelector('input[name="reviewId"]')).toHaveValue(review);
});

it("keeps a stale or malformed property page unavailable without falling back to its first page", async () => {
  api.getAssistedPossessionPropertyPage.mockResolvedValueOnce({ mode: "invalid_cursor" });
  await readPage(`${path}?importJob=${job}&possessionPropertyAfter=${property}`);
  expect(screen.getByRole("link", { name: "Return to first properties" })).toHaveAttribute("href", `${path}?importJob=${job}#scheduled-possession`);
  expect(screen.queryByRole("heading", { name: "Held property" })).not.toBeInTheDocument();
  expect(api.getAssistedPossessionPropertyPage).toHaveBeenCalledExactlyOnceWith(org, job, receipt, property, undefined);
  cleanup();
  api.getAssistedPossessionPropertyPage.mockClear();

  await readPage(`${path}?importJob=${job}&possessionPropertyAfter=malformed`);
  expect(screen.getByRole("link", { name: "Return to first properties" })).toBeVisible();
  expect(api.getAssistedPossessionPropertyPage).not.toHaveBeenCalled();
});

it("carries the property-page job and cursor through MFA without reading any stage rows", async () => {
  api.getAssistedWorkspaceCase.mockResolvedValueOnce({ mode: "mfa" });
  const href = `${path}?importJob=${job}&possessionPropertyAfter=${property}#scheduled-possession`;
  await readPage(href);
  expect(api.getAssistedPossessionPropertyPage).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", `/settings/security/mfa?returnTo=${encodeURIComponent(href)}`);
});

it("requires deliberate recovery when a property-page link points to a previous import", async () => {
  await readPage(`${path}?importJob=${alternateJob}&possessionPropertyAfter=${alternateProperty}#scheduled-possession`);
  expect(screen.getByText("This scheduled possession link is unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Review the current import" })).toHaveAttribute("href", `${path}?importJob=${job}#scheduled-possession`);
  expect(api.getAssistedPossessionPropertyPage).not.toHaveBeenCalled();
  expect(api.getAssistedCutoverReview).not.toHaveBeenCalled();
  expect(api.getAssistedPossessionPropertyDetail).not.toHaveBeenCalled();
});

it("passes the recovered off-page property and its valid tenancy cursor to the cutover review", async () => {
  api.getAssistedCutoverReview.mockResolvedValueOnce({ proof, latestReview: historicalReview });
  api.getAssistedPossessionPropertyPage.mockImplementationOnce(stagePage([], { selected: heldStage }));
  api.getAssistedPossessionPropertyDetail.mockResolvedValueOnce({ mode: "ready", nextId: null, items: [] });
  await readPage(`${path}?possessionProperty=${property}&importJob=${job}&possessionAfter=${tenancy}#scheduled-possession`);
  const reviewButton = screen.getByRole<HTMLButtonElement>("button", { name: "Record cutover review" });
  expect(Object.fromEntries(new FormData(reviewButton.form!))).toMatchObject({
    returnPropertyId: property, returnImportJobId: job, returnTenancyAfter: tenancy,
    validationReceiptId: receipt, proofHash,
  });
});
