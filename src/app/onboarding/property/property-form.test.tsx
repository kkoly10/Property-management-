import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountingBookOption } from "@/lib/data/portfolio";
import { createPropertyAction } from "./actions";
import { PropertyForm } from "./property-form";

vi.mock("./actions", () => ({ createPropertyAction: vi.fn() }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const operationKey = "20000000-0000-4000-8000-000000000001";
const books: AccountingBookOption[] = [
  { id: "book-ca", organizationId, operatingEntityId: "entity-ca", countryCode: "CA", currencyCode: "CAD", label: "Canada book" },
  { id: "book-mx", organizationId, operatingEntityId: "entity-mx", countryCode: "MX", currencyCode: "MXN", label: "Mexico book" },
];
const workspaceGeography = { headquartersCountryCode: "CA", defaultTimeZone: "America/Vancouver" } as const;

afterEach(() => { cleanup(); vi.resetAllMocks(); });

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

describe("property setup error recovery", () => {
  it.each([
    { locale: "en-US", create: "Create property", street: "Street address", fieldError: "Enter the street address.",
      message: "Check the highlighted fields.", bookLabel: "Operating entity and accounting book", name: "Property name", timeZone: "Time zone" },
    { locale: "es-MX", create: "Crea la propiedad", street: "Calle y número",
      fieldError: "Escribe la calle y el número con un máximo de 200 caracteres.", message: "Revisa los campos marcados.",
      bookLabel: "Entidad operativa y libro contable", name: "Nombre de la propiedad", timeZone: "Zona horaria" },
  ] as const)("focuses the $locale validation summary and retains the selected draft inputs", async (example) => {
    vi.mocked(createPropertyAction).mockResolvedValueOnce({ status: "error", message: example.message,
      fieldErrors: { addressLine1: [example.fieldError] } });
    // A non-default book exposes React's native reset even when the controlled state survives.
    render(<PropertyForm locale={example.locale} books={books} organizationId={organizationId} operationKey={operationKey}
      draft={{ revision: 2, fields: { accountingBookId: "book-mx", timeZone: "America/Cancun" } }} />);
    const name = screen.getByLabelText(example.name);
    const create = screen.getByRole("button", { name: example.create });
    const book = screen.getByLabelText(example.bookLabel);
    const timeZone = screen.getByLabelText(example.timeZone);
    expect(book).toHaveValue("book-mx");
    expect(timeZone).toHaveValue("America/Cancun");
    fireEvent.change(name, { target: { value: "Maple Court" } });
    create.focus();
    fireEvent.click(create);

    const summary = await screen.findByRole("alert");
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent(example.message);
    const street = screen.getByLabelText(example.street);
    expect(street).toHaveAttribute("aria-invalid", "true");
    expect(street).toHaveAccessibleDescription(example.fieldError);
    expect(name).toHaveValue("Maple Court");
    expect(book).toHaveValue("book-mx");
    expect(timeZone).toHaveValue("America/Cancun");
  });

  it("focuses a form error without a corresponding invalid field", async () => {
    const message = "This draft changed in another tab or device. Reload to review the saved version.";
    vi.mocked(createPropertyAction).mockResolvedValueOnce({ status: "error", message });
    render(<PropertyForm books={books} organizationId={organizationId} operationKey={operationKey} />);
    fireEvent.click(screen.getByRole("button", { name: "Create property" }));
    const summary = await screen.findByRole("alert");
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent(message);
    expect(screen.getByLabelText("Street address")).toHaveAttribute("aria-invalid", "false");
  });

  it("retains the saved form values and advances to the returned draft revision", async () => {
    vi.mocked(createPropertyAction).mockResolvedValueOnce({ status: "success", revision: 3,
      message: "Draft saved. You can continue on another device." });
    render(<PropertyForm books={books} organizationId={organizationId} operationKey={operationKey}
      draft={{ revision: 2, fields: { accountingBookId: "book-ca" } }} />);
    const book = screen.getByLabelText("Operating entity and accounting book");
    const timeZone = screen.getByLabelText("Time zone");
    const save = screen.getByRole("button", { name: "Save property draft" });
    fireEvent.change(book, { target: { value: "book-mx" } });
    fireEvent.change(timeZone, { target: { value: "America/Cancun" } });
    fireEvent.click(save);

    expect(await screen.findByRole("status")).toHaveTextContent("Draft saved.");
    const submitted = vi.mocked(createPropertyAction).mock.calls[0][1];
    expect(submitted.get("saveDraft")).toBe("yes");
    expect(submitted.get("accountingBookId")).toBe("book-mx");
    expect(submitted.get("timeZone")).toBe("America/Cancun");
    expect(new FormData(save.closest("form")!).get("revision")).toBe("3");
    expect(book).toHaveValue("book-mx");
    expect(timeZone).toHaveValue("America/Cancun");
  });
});
