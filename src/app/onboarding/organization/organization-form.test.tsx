import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildConsentBinding, listArchivedLegalDocuments, resolveOrganizationConsent } from "@/lib/legal/registry";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { createOrganizationAction } from "./actions";
import { organizationConsentReview } from "./consent-review";
import { OrganizationForm } from "./organization-form";

vi.mock("./actions", () => ({ createOrganizationAction: vi.fn() }));

const legal = resolveOrganizationConsent({ requirePublished: true });
if (!legal.ok) throw new Error("Workspace consent must resolve to the published artifacts.");
const formProps = {
  initialCustomerPath: "self_managing",
  initialCountry: "CA",
  idempotencyKey: "10000000-0000-4000-8000-000000000001",
  consentReview: organizationConsentReview(legal.binding),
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
    expect(submitted.get("consentVersion")).toBe(formProps.consentReview.version);
  });

  it.each(["en-US", "es-MX"] as const)("keeps %s setup inputs and requires explicit current document review and acceptance", async (locale) => {
    const archived = organizationConsentReview(buildConsentBinding(listArchivedLegalDocuments()));
    const current = formProps.consentReview;
    const intentId = "20000000-0000-4000-8000-000000000002";
    const copy = WORKSPACE_SETUP_COPY[locale];
    const submit = vi.mocked(createOrganizationAction);
    submit.mockResolvedValueOnce({ status: "consent_changed", consentReview: current, revision: 2 });
    submit.mockResolvedValueOnce({ status: "success", message: "Saved.", revision: 3 });
    submit.mockResolvedValueOnce({ status: "success", message: "Finished." });

    render(<OrganizationForm {...formProps} consentReview={archived} presentationLocale={locale} signupIntentId={intentId} />);
    const consent = screen.getByRole("checkbox");
    const workspaceName = screen.getByLabelText(copy.displayName);
    const identifier = screen.getByLabelText(copy.slug);
    fireEvent.change(workspaceName, { target: { value: "Maple Court New Name" } });
    fireEvent.change(identifier, { target: { value: "maple-court-new" } });
    fireEvent.change(screen.getByLabelText(copy.customerPath), { target: { value: "property_manager" } });
    fireEvent.change(screen.getByLabelText(copy.timeZone), { target: { value: "America/Vancouver" } });
    fireEvent.click(consent);
    fireEvent.click(screen.getByRole("button", { name: copy.createSubmit }));

    const warning = await screen.findByRole("alert");
    await waitFor(() => expect(warning).toHaveFocus());
    expect(warning).toHaveTextContent(copy.legalChanged);
    expect(consent).toBeDisabled();
    expect(consent).not.toBeChecked();
    expect(screen.getByRole("button", { name: copy.createSubmit })).toBeDisabled();
    expect(submit.mock.calls[0][1].get("consentVersion")).toBe(archived.version);
    expect(screen.getByTestId("consent-statement")).toHaveTextContent(`v${archived.documents[0].version}`);

    fireEvent.click(screen.getByRole("button", { name: copy.saveDraft }));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved.");
    expect(screen.getByRole("button", { name: copy.createSubmit })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: copy.legalReview }));
    await waitFor(() => expect(screen.getByText(copy.legalReviewInstructions)).toHaveFocus());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(consent).toBeEnabled();
    expect(consent).not.toBeChecked();
    expect(screen.getByRole("button", { name: copy.createSubmit })).toBeDisabled();
    for (const document of current.documents) {
      const link = screen.getByRole("link", { name: document.title });
      expect(link).toHaveAttribute("href", document.route);
      expect(link).toHaveAttribute("lang", "en-US");
      expect(link).toHaveAttribute("target", "_blank");
      expect(screen.getByTestId("consent-statement")).toHaveTextContent(`v${document.version}, ${copy.legalEffective} ${document.effectiveDate}`);
    }

    fireEvent.click(consent);
    fireEvent.click(screen.getByRole("button", { name: copy.createSubmit }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Finished."));
    const submitted = submit.mock.calls[2][1];
    expect(Object.fromEntries(submitted)).toMatchObject({
      acceptedTerms: "on", consentVersion: current.version, lang: locale, setupRevision: "3",
      signupIntentId: intentId, idempotencyKey: formProps.idempotencyKey, startPath: "self_managing",
      displayName: "Maple Court New Name", slug: "maple-court-new", customerPath: "property_manager",
      headquartersCountryCode: "CA", defaultLocale: "fr-CA", defaultTimeZone: "America/Vancouver",
    });
    expect(consent).not.toBeChecked();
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
    expect(values.get("consentVersion")).toBe(formProps.consentReview.version);
  });
});
