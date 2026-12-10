import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountingBookOption } from "@/lib/data/portfolio";
import { PropertyForm } from "./property-form";

vi.mock("./actions", () => ({ createPropertyAction: vi.fn() }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const operationKey = "20000000-0000-4000-8000-000000000001";
const books: AccountingBookOption[] = [
  { id: "book-ca", organizationId, operatingEntityId: "entity-ca", countryCode: "CA", currencyCode: "CAD", label: "Canada book" },
  { id: "book-mx", organizationId, operatingEntityId: "entity-mx", countryCode: "MX", currencyCode: "MXN", label: "Mexico book" },
];
const workspaceGeography = { headquartersCountryCode: "CA", defaultTimeZone: "America/Vancouver" } as const;

afterEach(cleanup);

describe("property setup geography", () => {
  it("suggests the workspace time zone in its own country and resets the suggestion to the newly selected book’s geography", () => {
    render(<PropertyForm books={books} organizationId={organizationId} operationKey={operationKey} workspaceGeography={workspaceGeography} />);
    const book = screen.getByLabelText("Operating entity and accounting book");
    const country = screen.getByLabelText("Country");
    const timeZone = screen.getByLabelText("Time zone");
    expect(book).toHaveDisplayValue("Canada book · CAD");
    expect(country).toHaveValue("Canada");
    expect(timeZone).toHaveValue("America/Vancouver");
    fireEvent.change(book, { target: { value: "book-mx" } });
    expect(book).toHaveDisplayValue("Mexico book · MXN");
    expect(country).toHaveValue("Mexico");
    expect(timeZone).toHaveValue("America/Mexico_City");
    expect(screen.queryByRole("option", { name: "America/Vancouver" })).not.toBeInTheDocument();
    fireEvent.change(book, { target: { value: "book-ca" } });
    expect(timeZone).toHaveValue("America/Vancouver");
  });

  it("restores the draft’s explicit time zone even if it differs from the workspace suggestion", () => {
    render(<PropertyForm books={books} organizationId={organizationId} operationKey={operationKey} workspaceGeography={workspaceGeography}
      draft={{ revision: 2, fields: { accountingBookId: "book-ca", timeZone: "America/Moncton" } }} />);
    expect(screen.getByLabelText("Time zone")).toHaveValue("America/Moncton");
  });

  it("presents localized labels without changing draft values or the book's operating geography", () => {
    render(<PropertyForm locale="es-MX" books={books} organizationId={organizationId} operationKey={operationKey}
      draft={{ revision: 2, fields: { accountingBookId: "book-ca", timeZone: "America/Moncton", propertyType: "mixed_use" } }} />);

    const book = screen.getByLabelText("Entidad operativa y libro contable");
    expect(book).toHaveDisplayValue("Canada book · CAD");
    expect(screen.getByLabelText("País")).toHaveValue("Canadá");
    expect(screen.getByLabelText("Zona horaria")).toHaveValue("America/Moncton");
    expect(screen.getByLabelText("Tipo de propiedad")).toHaveDisplayValue("Uso mixto");
    expect(screen.getByRole("button", { name: "Guarda el borrador de la propiedad" })).toBeVisible();

    fireEvent.change(book, { target: { value: "book-mx" } });
    expect(book).toHaveDisplayValue("Mexico book · MXN");
    expect(screen.getByLabelText("País")).toHaveValue("México");
    expect(screen.getByLabelText("Zona horaria")).toHaveValue("America/Mexico_City");
  });
});
