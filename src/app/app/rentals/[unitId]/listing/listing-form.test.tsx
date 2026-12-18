import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), refresh: vi.fn(), discovery: false }));
vi.mock("@/lib/marketing/rental-discovery", () => ({
  get RENTAL_DISCOVERY_ENABLED() { return mocks.discovery; },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl: vi.fn() }) } }),
}));

import { RentalListingForm } from "./listing-form";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { ListingPhotoOption, RentalListingRow } from "@/lib/data/rental-listings";
import { mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";
import {
  rentalListingPublishActorHeader, rentalListingPublishReceiptHeader, rentalListingPublishRejectionHeader,
} from "@/lib/validation/rental-listing";

const ORG = "91000000-0000-4000-8000-000000000091";
const ACTOR = "90000000-0000-4000-8000-000000000090";
const UNIT = "92000000-0000-4000-8000-000000000092";
const LISTING = "93000000-0000-4000-8000-000000000093";
const PUBLIC = "94000000-0000-4000-8000-000000000094";
const VERSION = "95000000-0000-4000-8000-000000000095";
const DOCUMENT = "96000000-0000-4000-8000-000000000096";

const okay = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const issued = { listingId: LISTING, publicId: PUBLIC, status: "published", visibility: "unlisted", version: 3 };
const livePublication = { ...issued, availableOn: "2026-10-01" };
const publicationReceipt = (_url: string, init: RequestInit, patch: Record<string, unknown> = {}) =>
  okay({ ...issued, ...patch }, 200, { [rentalListingPublishReceiptHeader]: new Headers(init.headers).get("idempotency-key")! });
const publicationRefusal = (message: string, status = 422) =>
  okay({ error: message }, status, { [rentalListingPublishRejectionHeader]: "true" });

const listing: RentalListingRow = {
  id: LISTING, public_id: PUBLIC, organization_id: ORG, property_id: "97000000-0000-4000-8000-000000000097",
  unit_id: UNIT, title: "Basement apartment",
  summary: "A private basement apartment with a separate entrance and driveway parking.",
  rent_amount_minor: 135000, currency_code: "USD", available_on: "2026-10-01",
  lease_term_text: "12 months", pets_text: "Ask about pets",
  utilities_text: "Water included", parking_text: "One driveway space",
  status: "draft", visibility: "unlisted", version: 2, published_at: null, discovered_at: null,
};
const photo: ListingPhotoOption = {
  versionId: VERSION, documentId: DOCUMENT, status: "clean", originalFilename: "basement.jpg",
  mimeType: "image/jpeg", uploadedAt: "2026-09-26T00:00:00Z",
  altText: "Private basement entrance", sortOrder: 0, attached: true,
};

function editor(initialListing: RentalListingRow | null = listing, initialPhotos = [photo], locale: AuthEntryLocale = "en-US",
  actorId = ACTOR, inventoryBlocked = false) {
  return <RentalListingForm
    organizationId={ORG} actorId={actorId} unitId={UNIT} unitName="Basement apartment" currencyCode="USD"
    initialListing={initialListing} initialPhotos={initialPhotos}
    shareOrigin="https://rent.crecyos.com" disabled={false} locale={locale} inventoryBlocked={inventoryBlocked}
  />;
}
function mount(initialListing?: RentalListingRow | null, initialPhotos?: ListingPhotoOption[], locale?: AuthEntryLocale) {
  return render(editor(initialListing, initialPhotos, locale));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.discovery = false;
  vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("shareable listing recovery", () => {
  it("withholds sharing and keeps closure available for a retained mixed-inventory listing", () => {
    render(editor({ ...listing, status: "published", visibility: "discoverable" }, [photo], "es-MX", ACTOR, true));
    expect(screen.getByText(mixedHomeInventoryCopy["es-MX"])).toBeVisible();
    expect(screen.queryByDisplayValue(`https://rent.crecyos.com/l/${PUBLIC}`)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Pausa/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /^Cierra/ })).toBeEnabled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("does not treat the original receipt as shareable when exact current inventory is blocked", async () => {
    mocks.fetch.mockImplementationOnce(publicationReceipt)
      .mockResolvedValueOnce(okay({ ...livePublication, inventoryBlocked: true }));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Publish share link" }));
    expect(await screen.findByText(mixedHomeInventoryCopy["en-US"])).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy" })).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(`https://rent.crecyos.com/l/${PUBLIC}`)).not.toBeInTheDocument();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it("corrects an invalid Spanish draft field before sending and retries the same Canadian request after a timeout", async () => {
    mocks.fetch.mockResolvedValueOnce(okay({ error: "upstream timeout" }, 502)).mockResolvedValueOnce(okay({
      listingId: LISTING, publicId: PUBLIC, status: "draft", visibility: "unlisted", version: 1, photoCount: 0,
    }));
    render(<RentalListingForm organizationId={ORG} actorId={ACTOR} unitId={UNIT} unitName="Departamento de prueba"
      currencyCode="CAD" initialListing={null} initialPhotos={[]} shareOrigin="https://rent.crecyos.com"
      disabled={false} locale="es-MX" />);
    const title = screen.getByLabelText("Título del anuncio");
    const rent = screen.getByLabelText("Renta mensual (CAD)");
    const save = screen.getByRole("button", { name: "Guarda el borrador" });
    expect(title).toHaveValue("Departamento de prueba");
    expect(screen.queryByRole("button", { name: "Publica el enlace para compartir" })).toBeNull();
    fireEvent.click(save);
    const rejected = await screen.findByRole("alert");
    expect(rejected).toHaveFocus();
    expect(rent).toHaveAccessibleDescription("Ingresa la renta con un máximo de dos decimales.");
    expect(rent).toBeEnabled();
    expect(mocks.fetch).not.toHaveBeenCalled();
    fireEvent.change(rent, { target: { value: "1450.25" } });
    fireEvent.change(screen.getByLabelText("Disponible a partir del"), { target: { value: "2027-02-01" } });
    fireEvent.click(save);
    const retry = await screen.findByRole("button", { name: "Reintenta el mismo guardado" });
    expect(rent).toBeDisabled();
    fireEvent.click(retry);
    expect(await screen.findByText("Borrador privado")).toBeVisible();
    expect(screen.getByRole("button", { name: "Publica el enlace para compartir" })).toBeDisabled();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0]);
    expect(mocks.fetch.mock.calls[0][0]).toBe("/api/v1/rental-listings");
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toMatchObject({
      organizationId: ORG, unitId: UNIT, expectedVersion: 0, details: { rentAmountMinor: 145025, visibility: "unlisted", photos: [] },
    });
  });

  it("previews and saves public criteria together with evidence and alternatives", async () => {
    const applicationRequirements = {
      criteriaText: "The landlord reviews proof of income and ID.",
      requiredDocumentTypes: ["identity", "income_evidence"],
      acceptedAlternatives: "An offer letter can replace paystubs.",
    };
    mocks.fetch.mockResolvedValueOnce(okay({
      listingId: LISTING, publicId: PUBLIC, status: "draft", visibility: "unlisted", version: 3,
      applicationRequirements: { ...applicationRequirements, requirementsVersion: VERSION },
    }));
    mount();
    fireEvent.change(screen.getByLabelText("Income, credit, and other criteria"), { target: { value: applicationRequirements.criteriaText } });
    expect(screen.queryByRole("checkbox", { name: "Applicant-provided credit information" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Government-issued ID" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Paystubs or other proof of income" }));
    fireEvent.change(screen.getByLabelText("Accepted alternatives"), { target: { value: applicationRequirements.acceptedAlternatives } });
    expect(screen.getByText("Preview what renters will see")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText(/Listing draft saved/);
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).details.applicationRequirements).toEqual(applicationRequirements);
  });

  it("keeps a saved credit requirement visible so the landlord can clear it, then stops offering it", () => {
    mount({ ...listing, application_requirements: {
      requirementsVersion: VERSION, criteriaText: "Older criteria", requiredDocumentTypes: ["credit_evidence"], acceptedAlternatives: "",
    } });
    const credit = screen.getByRole("checkbox", { name: "Applicant-provided credit information" });
    expect(credit).toBeChecked();
    fireEvent.click(credit);
    expect(screen.queryByRole("checkbox", { name: "Applicant-provided credit information" })).not.toBeInTheDocument();
  });

  it("preserves Spanish-authored criteria and the evidence codes through the localized editor", async () => {
    const requirements = {
      criteriaText: "Revisamos los comprobantes de ingresos que presentes.",
      requiredDocumentTypes: ["income_evidence"],
      acceptedAlternatives: "También aceptamos una carta de oferta.",
    };
    mocks.fetch.mockResolvedValueOnce(okay({ listingId: LISTING, publicId: PUBLIC, status: "draft", visibility: "unlisted", version: 3,
      applicationRequirements: { ...requirements, requirementsVersion: VERSION } }));
    mount(listing, [photo], "es-MX");
    fireEvent.change(screen.getByLabelText("Criterios de ingresos, crédito y otros aspectos"), { target: { value: requirements.criteriaText } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Recibos de nómina u otros comprobantes de ingresos" }));
    fireEvent.change(screen.getByLabelText("Alternativas aceptadas"), { target: { value: requirements.acceptedAlternatives } });
    fireEvent.click(screen.getByText("Mira cómo aparecerán los requisitos (etiquetas en inglés)"));
    expect(screen.getByText("What to provide").closest("[lang]")).toHaveAttribute("lang", "en-US");
    expect(screen.getByText(requirements.criteriaText, { selector: "p" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
    fireEvent.click(screen.getByRole("button", { name: "Guarda el borrador" }));
    await screen.findByText("Se guardó el borrador. El anuncio seguirá privado hasta que lo publiques.");
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).details.applicationRequirements).toEqual(requirements);
  });

  it("retries an ambiguous draft save with the same payload and idempotency key", async () => {
    mocks.fetch
      .mockResolvedValueOnce(okay({ error: "upstream timeout" }, 502))
      .mockResolvedValueOnce(okay({
        listingId: LISTING, publicId: PUBLIC, status: "draft", visibility: "unlisted", version: 1, photoCount: 0,
      }));
    mount(null, []);
    fireEvent.change(screen.getByLabelText("Monthly rent (USD)"), { target: { value: "1350.00" } });
    fireEvent.change(screen.getByLabelText("Available on"), { target: { value: "2026-10-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText(/Confirm the previous operation before editing/);
    expect(screen.getByLabelText("Listing title")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText(/Listing draft saved/);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.fetch.mock.calls[1][1].body).toBe(mocks.fetch.mock.calls[0][1].body);
    expect(mocks.fetch.mock.calls[1][1].headers["idempotency-key"])
      .toBe(mocks.fetch.mock.calls[0][1].headers["idempotency-key"]);
  });
  it("retries an ambiguous publish with the same actor and payload, then verifies the exact live listing", async () => {
    mocks.fetch
      .mockResolvedValueOnce(okay({ error: "worker timeout" }, 502))
      .mockImplementationOnce(publicationReceipt)
      .mockResolvedValueOnce(okay(livePublication));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Publish share link" }));
    const retry = await screen.findByRole("button", { name: "Retry same publication" });
    expect(screen.getByLabelText("Listing title")).toBeDisabled();
    expect(screen.queryByLabelText("Shareable listing URL")).toBeNull();
    fireEvent.click(retry);
    await screen.findByText(/Listing published as unlisted/);
    expect(screen.getByLabelText("Shareable listing URL")).toHaveValue(`https://rent.crecyos.com/l/${PUBLIC}`);
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0]);
    expect(mocks.fetch.mock.calls[1][1].headers[rentalListingPublishActorHeader]).toBe(ACTOR);
    expect(mocks.fetch.mock.calls[2]).toEqual([
      `/api/v1/rental-listings/status?organizationId=${ORG}&unitId=${UNIT}&listingId=${LISTING}`,
      { cache: "no-store", method: "GET", headers: { [rentalListingPublishActorHeader]: ACTOR } },
    ]);
  });

  it("shows the newer pause after a committed publish response was lost and a later refusal did not resolve it", async () => {
    mocks.fetch.mockRejectedValueOnce(new TypeError("Response lost"))
      .mockResolvedValueOnce(publicationRefusal("Operator unavailable", 401))
      .mockImplementationOnce(publicationReceipt)
      .mockResolvedValueOnce(okay({ ...livePublication, status: "paused", version: 4 }));
    mount({ ...listing, status: "paused" });
    fireEvent.click(screen.getByRole("button", { name: "Publish share link" }));
    const retry = await screen.findByRole("button", { name: "Retry same publication" });
    fireEvent.click(retry);
    await screen.findByText("Listing update unconfirmed");
    expect(screen.getByLabelText("Available on")).toBeDisabled();
    fireEvent.click(await screen.findByRole("button", { name: "Retry same publication" }));
    await screen.findByText("Publication recorded. This listing has changed since then.");
    expect(screen.getByText("Current listing status: paused.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Reload this listing" })).toHaveAttribute("href", `/app/rentals/${UNIT}/listing`);
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
    expect(screen.queryByText(/Listing published as unlisted/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry same publication" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
    expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0]);
    expect(mocks.fetch.mock.calls[2]).toEqual(mocks.fetch.mock.calls[0]);
    expect(mocks.fetch.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "POST", "POST", "GET"]);
  });

  it("rechecks only the current listing after a valid receipt and keeps mismatched readback locked", async () => {
    mocks.fetch.mockImplementationOnce(publicationReceipt)
      .mockResolvedValueOnce(okay({ ...livePublication, listingId: VERSION, version: 4 }))
      .mockResolvedValueOnce(okay({ ...livePublication, availableOn: "2026-11-01" }))
      .mockResolvedValueOnce(okay(livePublication));
    mount(listing, [photo], "es-MX");
    fireEvent.click(screen.getByRole("button", { name: "Publica el enlace para compartir" }));
    await screen.findByText("Se registró la publicación. No se pudo comprobar el estado actual del anuncio.");
    expect(screen.getByRole("link", { name: "Vuelve a cargar el anuncio" })).toHaveAttribute("href", `/app/rentals/${UNIT}/listing?lang=es-MX`);
    expect(screen.queryByRole("button", { name: "Reintenta la misma publicación" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Comprueba el estado actual del anuncio" }));
    fireEvent.click(await screen.findByRole("button", { name: "Comprueba el estado actual del anuncio" }));
    await screen.findByText("El anuncio se publicó para compartir por enlace y queda fuera de la búsqueda de Crecy.");
    expect(mocks.fetch.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "GET", "GET", "GET"]);
    expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[2]);
    expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[3]);
  });

  it.each([
    { publicId: VERSION }, { listingId: VERSION }, { version: 4 }, { status: "paused" }, { visibility: "discoverable" },
  ])("does not accept a mismatched publication receipt %j", async (patch) => {
    mocks.fetch.mockImplementationOnce((url, init) => publicationReceipt(url, init, patch));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Publish share link" }));
    expect(await screen.findByRole("button", { name: "Retry same publication" })).toBeEnabled();
    expect(screen.queryByText(/Listing published as unlisted/)).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps a valid-shaped response with a different operation key uncertain", async () => {
    mocks.fetch.mockResolvedValueOnce(okay(issued, 200, { [rentalListingPublishReceiptHeader]: VERSION }));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Publish share link" }));
    expect(await screen.findByRole("button", { name: "Retry same publication" })).toBeEnabled();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("withholds replay and share controls when the verified editor actor changes", async () => {
    mocks.fetch.mockRejectedValueOnce(new TypeError("Response lost"));
    const mounted = mount();
    fireEvent.click(screen.getByRole("button", { name: "Publish share link" }));
    await screen.findByRole("button", { name: "Retry same publication" });
    mounted.rerender(editor(listing, [photo], "en-US", VERSION));
    expect(screen.getByText("Sign in with the original account and reopen this listing to continue.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry same publication" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("releases the form after a marked first refusal while preserving the actionable error", async () => {
    const message = "The advertised date overlaps a tenancy. Choose an available date before publishing.";
    mocks.fetch.mockResolvedValueOnce(publicationRefusal(message));
    mount({ ...listing, status: "paused" });
    fireEvent.click(screen.getByRole("button", { name: "Publish share link" }));
    await screen.findByText(message);
    expect(screen.getByLabelText("Available on")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Retry same publication" })).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the listing explicitly unlisted and shareable", () => {
    mount();
    expect(screen.getByText("Unlisted / shareable")).toBeInTheDocument();
    expect(screen.getByDisplayValue("https://rent.crecyos.com/l/" + PUBLIC)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /marketplace|discover/i })).not.toBeInTheDocument();
  });
});

describe("listing discovery controls", () => {
  beforeEach(() => { mocks.discovery = true; });

  it("offers no discovery opt-in while public discovery is off for the pilot", () => {
    mocks.discovery = false;
    mount({ ...listing, status: "published", version: 3, published_at: "2026-10-09T20:00:00Z" });
    expect(screen.getByDisplayValue(`https://rent.crecyos.com/l/${PUBLIC}`)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add to Crecy discovery" })).not.toBeInTheDocument();
  });

  it("still lets a listing already in discovery be removed while discovery is off", () => {
    mocks.discovery = false;
    mount({ ...listing, status: "published", visibility: "discoverable", version: 3, published_at: "2026-10-09T20:00:00Z" });
    expect(screen.getByRole("button", { name: "Remove from discovery" })).toBeEnabled();
  });

  it("keeps publishing and search enrollment separate in the Spanish editor", async () => {
    mocks.fetch
      .mockImplementationOnce(publicationReceipt)
      .mockResolvedValueOnce(okay(livePublication))
      .mockResolvedValueOnce(okay({ listingId: LISTING, publicId: PUBLIC, status: "published", visibility: "discoverable", version: 4 }))
      .mockResolvedValueOnce(okay({ listingId: LISTING, publicId: PUBLIC, status: "published", visibility: "unlisted", version: 5 }))
      .mockResolvedValueOnce(okay({ listingId: LISTING, publicId: PUBLIC, status: "paused", visibility: "unlisted", version: 6 }));
    mount(listing, [photo], "es-MX");
    const searchAction = "Agrega a la búsqueda de Crecy";
    expect(screen.queryByRole("button", { name: searchAction })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Publica el enlace para compartir" }));
    await screen.findByText("El anuncio se publicó para compartir por enlace y queda fuera de la búsqueda de Crecy.");
    expect(screen.getByText("Publicado", { exact: true })).toBeVisible();
    const shareLink = `https://rent.crecyos.com/l/${PUBLIC}`;
    expect(screen.getByLabelText("Enlace del anuncio para compartir")).toHaveValue(shareLink);
    expect(mocks.fetch.mock.calls[0][0]).toBe("/api/v1/rental-listings/status");
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ organizationId: ORG, listingId: LISTING, expectedVersion: 2, status: "published" });

    fireEvent.click(screen.getByRole("button", { name: searchAction }));
    await screen.findByText("Visible en la búsqueda de Crecy");
    expect(mocks.fetch.mock.calls[2][0]).toBe("/api/v1/rental-listings/visibility");
    expect(JSON.parse(mocks.fetch.mock.calls[2][1].body)).toEqual({ organizationId: ORG, listingId: LISTING, expectedVersion: 3, visibility: "discoverable" });

    fireEvent.click(screen.getByRole("button", { name: "Quita de la búsqueda de Crecy" }));
    await screen.findByText("Se quitó el anuncio de la búsqueda de Crecy. El enlace directo sigue funcionando.");
    expect(screen.getByLabelText("Enlace del anuncio para compartir")).toHaveValue(shareLink);
    expect(JSON.parse(mocks.fetch.mock.calls[3][1].body)).toMatchObject({ expectedVersion: 4, visibility: "unlisted" });

    fireEvent.click(screen.getByRole("button", { name: "Pausa el anuncio" }));
    await screen.findByText("Se pausó el anuncio. Su enlace dejó de funcionar.");
    expect(screen.getByText("En pausa", { exact: true })).toBeVisible();
    expect(screen.queryByRole("button", { name: searchAction })).toBeNull();
    expect(JSON.parse(mocks.fetch.mock.calls[4][1].body)).toMatchObject({ expectedVersion: 5, status: "paused" });
  });

  it("requires an explicit action to add and remove a published listing from Crecy search", async () => {
    const published: RentalListingRow = {
      ...listing,
      status: "published",
      version: 3,
      published_at: "2026-10-09T20:00:00Z",
    };
    mocks.fetch
      .mockResolvedValueOnce(okay({
        listingId: LISTING, publicId: PUBLIC, status: "published",
        visibility: "discoverable", version: 4, discoveredAt: "2026-10-09T20:05:00Z",
      }))
      .mockResolvedValueOnce(okay({
        listingId: LISTING, publicId: PUBLIC, status: "published",
        visibility: "unlisted", version: 5, discoveredAt: null,
      }));

    mount(published);
    fireEvent.click(screen.getByRole("button", { name: "Add to Crecy discovery" }));
    await screen.findByText("Visible in Crecy search");
    expect(mocks.fetch.mock.calls[0][0]).toBe("/api/v1/rental-listings/visibility");
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toMatchObject({
      listingId: LISTING, expectedVersion: 3, visibility: "discoverable",
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove from discovery" }));
    await screen.findByText("Unlisted / shareable");
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body)).toMatchObject({
      listingId: LISTING, expectedVersion: 4, visibility: "unlisted",
    });
  });
});
