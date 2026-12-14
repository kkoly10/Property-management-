import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: vi.fn(), search: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: navigation.pathname, useSearchParams: navigation.search }));

import { OnboardingSteps } from "./onboarding-steps";

const fresh = { hasOrganization: false, hasBook: false, hasInventory: false, selfManaging: false };

function open(pathname: string, search: string, progress = fresh) {
  navigation.pathname.mockReturnValue(pathname);
  navigation.search.mockReturnValue(new URLSearchParams(search));
  render(<OnboardingSteps {...progress} />);
  return within(screen.getByRole("complementary", { name: "Avance de la configuración" }));
}

afterEach(cleanup);

it.each([
  { pathname: "/onboarding/organization", search: "path=self_managing&lang=es-MX", progress: fresh },
  { pathname: "/onboarding/continue", search: "path=self_managing&lang=es-MX", progress: fresh },
  { pathname: "/onboarding/landlord", search: "lang=es-MX", progress: { ...fresh, hasOrganization: true, hasBook: true } },
  { pathname: "/onboarding/organization", search: "lang=es-MX", progress: { ...fresh, hasOrganization: true, selfManaging: true } },
])("shows one landlord step on $pathname", ({ pathname, search, progress }) => {
  const steps = open(pathname, search, progress);
  expect(steps.getAllByRole("listitem")).toHaveLength(1);
  expect(steps.getByRole("listitem", { current: "step" })).toHaveTextContent("Espacio para rentas");
});

it.each([
  { search: "path=self_managing&path=property_manager&lang=es-MX", progress: fresh },
  { search: "path=property_manager&lang=es-MX", progress: { ...fresh, hasOrganization: true, selfManaging: true } },
])("keeps professional workspace setup for $search", ({ search, progress }) => {
  const steps = open("/onboarding/organization", search, progress);
  expect(steps.getAllByRole("listitem")).toHaveLength(3);
  expect(steps.getByRole("listitem", { current: "step" })).toHaveTextContent("Espacio de trabajo");
});

it("keeps the professional property step and derives earlier completions from the server records", () => {
  const steps = open("/onboarding/property", "path=self_managing&lang=es-MX", { ...fresh, hasOrganization: true, hasBook: true });
  const [workspace, book, property] = steps.getAllByRole("listitem");
  expect(workspace).toHaveTextContent("Espacio de trabajo");
  expect(book).toHaveTextContent("Entidad y libro");
  expect(workspace.querySelector("svg")).toBeInTheDocument();
  expect(book.querySelector("svg")).toBeInTheDocument();
  expect(property).toHaveAttribute("aria-current", "step");
  expect(property).toHaveTextContent("Primera propiedad");
  expect(property.querySelector("svg")).toBeNull();
});

it("keeps the recorded landlord workspace on the entity handoff regardless of the URL path preference", () => {
  const steps = open("/onboarding/entity", "path=property_manager&lang=es-MX", { ...fresh, hasOrganization: true, selfManaging: true });
  const [rental] = steps.getAllByRole("listitem");
  expect(steps.getAllByRole("listitem")).toHaveLength(1);
  expect(rental).toHaveTextContent("Espacio para rentas");
  expect(rental.querySelector("svg")).toBeInTheDocument();
});
