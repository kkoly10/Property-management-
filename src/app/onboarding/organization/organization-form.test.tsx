import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveOrganizationConsent } from "@/lib/legal/registry";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { createOrganizationAction } from "./actions";
import { OrganizationForm } from "./organization-form";

vi.mock("./actions", () => ({ createOrganizationAction: vi.fn() }));

const legal = resolveOrganizationConsent({ requirePublished: true });
if (!legal.ok) throw new Error("Workspace consent must resolve to the published artifacts.");
const formProps = {
  initialCustomerPath: "self_managing",
  initialCountry: "CA",
  idempotencyKey: "10000000-0000-4000-8000-000000000001",
  consentDocuments: legal.binding.documents,
  consentVersion: legal.binding.version,
  consentBlockedReason: null,
  savedDraft: { revision: 2, fields: { displayName: "Synthetic rental workspace", slug: "synthetic-rental-workspace", defaultLocale: "fr-CA", defaultTimeZone: "America/Halifax" } },
} as const;

afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("workspace form submissions", () => {
  it.each([
    { locale: "en-US", message: "Check the highlighted fields.", fieldError: "Use lowercase letters, numbers, and hyphens." },
    { locale: "es-MX", message: "Revisa los campos marcados.", fieldError: "Usa hasta 81 caracteres: letras minúsculas, números y guiones." },
  ] as const)("retains $locale draft values after a validation error and requires fresh consent", async ({ locale, message, fieldError }) => {
    vi.mocked(createOrganizationAction).mockResolvedValueOnce({ status: "error", message, fieldErrors: { slug: [fieldError] } });
    render(<OrganizationForm {...formProps} presentationLocale={locale} />);
    const copy = WORKSPACE_SETUP_COPY[locale];
    const path = screen.getByLabelText(copy.customerPath);
    const country = screen.getByLabelText(copy.country, { exact: true });
    const regionalLocale = screen.getByLabelText(copy.defaultLocale);
    const timeZone = screen.getByLabelText(copy.timeZone);
    const slug = screen.getByLabelText(copy.slug);
    const create = screen.getByRole("button", { name: copy.createSubmit });
    const consent = screen.getByRole("checkbox");
    expect(path).toHaveValue("self_managing");
    expect(country).toHaveValue("CA");
    expect(regionalLocale).toHaveValue("fr-CA");
    expect(timeZone).toHaveValue("America/Halifax");
    fireEvent.change(slug, { target: { value: "invalid slug" } });
    fireEvent.click(consent);
    create.focus();
    fireEvent.click(create);

    const summary = await screen.findByRole("alert");
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent(message);
    expect(slug).toHaveValue("invalid slug");
    expect(slug).toHaveAccessibleDescription(fieldError);
    expect(path).toHaveValue("self_managing");
    expect(country).toHaveValue("CA");
    expect(regionalLocale).toHaveValue("fr-CA");
    expect(timeZone).toHaveValue("America/Halifax");
    expect(consent).not.toBeChecked();
    const submitted = vi.mocked(createOrganizationAction).mock.calls[0][1];
    expect(submitted.get("acceptedTerms")).toBe("on");
    expect(submitted.get("consentVersion")).toBe(formProps.consentVersion);
  });

  it("keeps the submitted draft onscreen and clears consent after a successful save", async () => {
    vi.mocked(createOrganizationAction).mockResolvedValueOnce({ status: "success", revision: 3, message: "Draft saved." });
    render(<OrganizationForm {...formProps} />);
    const consent = screen.getByRole("checkbox");
    const save = screen.getByRole("button", { name: "Save workspace draft" });
    fireEvent.click(consent);
    fireEvent.click(save);

    expect(await screen.findByRole("status")).toHaveTextContent("Draft saved.");
    expect(consent).not.toBeChecked();
    const values = new FormData(save.closest("form")!);
    expect(values.get("setupRevision")).toBe("3");
    expect(values.get("customerPath")).toBe("self_managing");
    expect(values.get("headquartersCountryCode")).toBe("CA");
    expect(values.get("defaultLocale")).toBe("fr-CA");
    expect(values.get("defaultTimeZone")).toBe("America/Halifax");
    expect(values.get("acceptedTerms")).toBeNull();
    expect(values.get("consentVersion")).toBe(formProps.consentVersion);
  });
});
