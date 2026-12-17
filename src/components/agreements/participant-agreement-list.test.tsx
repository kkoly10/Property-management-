import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgreementList } from "./agreement-pages";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/rental-agreements", () => ({ listParticipantRentalAgreements: list }));

const agreementId = "10000000-0000-4000-8000-000000000001";
const afterId = "10000000-0000-4000-8000-000000000002";
const path = "/documents/agreements";
const agreement = {
  agreementId, title: "Older signed lease", propertyLabel: "Main Street", unitLabel: "2B",
  status: "executed", signedCount: 2, requiredCount: 2,
};

afterEach(() => { cleanup(); list.mockReset(); });

it("keeps direct terminal agreement details and next/first navigation on the participant route", async () => {
  list.mockResolvedValue({ mode: "ready", organizationId: null, agreements: [agreement], page: { nextId: agreementId } });
  render(await AgreementList({ surface: "participant", afterId, invalidCursor: false }));

  expect(list).toHaveBeenCalledExactlyOnceWith(afterId);
  expect(screen.getByRole("link", { name: /Older signed lease.*All parties signed/ })).toHaveAttribute("href", `${path}/${agreementId}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}?after=${agreementId}`);
  expect(screen.queryByRole("navigation", { name: "Queue filters" })).not.toBeInTheDocument();
});

it("gives an invalid cursor a first-page recovery path without loading any agreements", async () => {
  render(await AgreementList({ surface: "participant", afterId: null, invalidCursor: true }));
  expect(screen.getByRole("status")).toHaveTextContent("The requested page is unavailable.");
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", path);
  expect(list).not.toHaveBeenCalled();
});

it("keeps Spanish and the exact record on participant list and paging links", async () => {
  list.mockResolvedValue({ mode: "ready", organizationId: null, agreements: [agreement], page: { nextId: agreementId } });
  render(await AgreementList({ surface: "participant", afterId, invalidCursor: false, locale: "es-MX" }));
  expect(list).toHaveBeenCalledExactlyOnceWith(afterId);
  expect(screen.getByRole("link", { name: /Older signed lease.*Todas las partes firmaron/ }))
    .toHaveAttribute("href", `${path}/${agreementId}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Primera página" })).toHaveAttribute("href", `${path}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Página siguiente" })).toHaveAttribute("href", `${path}?after=${agreementId}&lang=es-MX`);
});

it("labels the rolling fallback as recent without offering pagination", async () => {
  list.mockResolvedValue({ mode: "ready", organizationId: null, agreements: [agreement], page: null });
  render(await AgreementList({ surface: "participant", afterId: null, invalidCursor: false }));
  expect(screen.getByRole("status")).toHaveTextContent("Showing up to 100 recent signing requests.");
  expect(screen.queryByRole("navigation", { name: "Signing request pages" })).not.toBeInTheDocument();
});
