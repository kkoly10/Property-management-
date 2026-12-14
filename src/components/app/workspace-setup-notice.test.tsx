import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { WorkspaceSetupNotice } from "./workspace-setup-notice";

afterEach(cleanup);

it("resumes portfolio setup in Spanish with the same Canadian annual preference", () => {
  render(<WorkspaceSetupNotice hasBook={true} locale="es-MX" pricing={{ plan: "pro", country: "CA", period: "annual" }} />);
  expect(screen.getByRole("alert")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("Plan preferido Pro · Canadá · anual.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Configura tu portafolio" })).toHaveAttribute("href", "/onboarding/property?lang=es-MX");
});

it("resumes entity and accounting book setup before portfolio setup if there is no open book", () => {
  render(<WorkspaceSetupNotice hasBook={false} locale="es-MX" pricing={null} />);
  expect(screen.getByText(/Configura una entidad y un libro contable antes/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Configura el libro contable" })).toHaveAttribute("href", "/onboarding/entity?lang=es-MX");
});

it("keeps the existing English continuation addresses", () => {
  const view = render(<WorkspaceSetupNotice hasBook={false} locale="en-US" pricing={null} />);
  expect(screen.getByRole("link", { name: "Set up accounting book" })).toHaveAttribute("href", "/onboarding/entity");
  view.rerender(<WorkspaceSetupNotice hasBook={true} locale="en-US" pricing={null} />);
  expect(screen.getByRole("link", { name: "Set up portfolio" })).toHaveAttribute("href", "/onboarding/property");
});

it("leaves the choice to the operator if more than one validated import is available", () => {
  render(<WorkspaceSetupNotice hasBook={true} locale="es-MX" pricing={null} importResume={{ mode: "multiple" }} />);
  expect(screen.getByRole("link", { name: "Abre el centro de importaciones" })).toHaveAttribute("href", "/app/imports?lang=es-MX");
  expect(screen.queryByRole("link", { name: "Revisa la importación validada" })).not.toBeInTheDocument();
});

it("describes an unavailable resume lookup while leaving ordinary setup usable", () => {
  render(<WorkspaceSetupNotice hasBook={true} locale="en-US" pricing={null} importResume={{ mode: "unavailable" }} />);
  expect(screen.getByText(/Saved import progress is unavailable/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Set up portfolio" })).toHaveAttribute("href", "/onboarding/property");
});
