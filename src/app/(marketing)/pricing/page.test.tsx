import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { formatPrice, PRICE_BOOKS } from "@/lib/marketing/pricing";
import PricingPage from "./page";

afterEach(cleanup);

const billing = () => screen.getByRole("group", { name: "Billing period" });
const countries = () => screen.getByRole("group", { name: "Country price book" });

it("opens public pricing with the existing English US monthly choices", async () => {
  render(await PricingPage({ searchParams: Promise.resolve({}) }));
  expect(within(billing()).getByRole("button", { name: "Monthly" })).toHaveAttribute("aria-pressed", "true");
  expect(within(countries()).getByRole("button", { name: "United States" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("link", { name: "Start with Pro" })).toHaveAttribute("href", "/signup?plan=pro&country=US&period=monthly");
  expect(screen.getByRole("link", { name: "See the landlord workflow" })).toHaveAttribute("href", "/landlords");
  expect(screen.getByText("What happens when the trial ends?")).toBeVisible();
  expect(screen.getByRole("link", { name: "support@crecyos.com" })).toHaveAttribute("href", "mailto:support@crecyos.com");
});

it("restores the Canadian annual selection and carries Spanish into the newly selected plan without an old intent", async () => {
  render(await PricingPage({ searchParams: Promise.resolve({
    country: "CA", period: "annual", lang: "es-MX", path: "property_manager", intent: "stale", plan: "pro", token_hash: "discard",
  }) }));
  const spanishBilling = screen.getByRole("group", { name: "Periodo de facturación" });
  const spanishCountries = screen.getByRole("group", { name: "Lista de precios por país" });
  expect(spanishBilling.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(within(spanishBilling).getByRole("button", { name: "Anual" })).toHaveAttribute("aria-pressed", "true");
  expect(within(spanishCountries).getByRole("button", { name: "Canadá" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Los precios se muestran en CAD según la lista de precios de Canadá.")).toBeVisible();
  expect(screen.getByText(formatPrice(PRICE_BOOKS.CA, PRICE_BOOKS.CA.plans.starter.annualMinor), { exact: true })).toBeVisible();
  const workflow = screen.getByRole("link", { name: "Ver cómo funciona para arrendadores" });
  expect(workflow).toHaveAttribute("href", "/landlords?lang=es-MX");
  expect(workflow).toHaveAttribute("lang", "es-MX");
  expect(screen.getAllByText("/ año")).toHaveLength(4);
  const starter = screen.getByRole("link", { name: "Comenzar con Starter" });
  expect(starter).toHaveAttribute("href", "/signup?path=property_manager&plan=starter&country=CA&period=annual&lang=es-MX");
  expect(screen.getAllByRole("link", { name: "Comenzar gratis" }).map((link) => link.getAttribute("href"))).toEqual([
    "/signup?path=property_manager&plan=free&country=CA&period=annual&lang=es-MX",
    "/signup?path=property_manager&lang=es-MX",
  ]);
  fireEvent.click(within(spanishBilling).getByRole("button", { name: "Mensual" }));
  expect(screen.getAllByText("/ mes")).toHaveLength(4);
  expect(starter).toHaveAttribute("href", "/signup?path=property_manager&plan=starter&country=CA&period=monthly&lang=es-MX");
  fireEvent.click(within(spanishCountries).getByRole("button", { name: "México" }));
  expect(screen.getByText(formatPrice(PRICE_BOOKS.MX, PRICE_BOOKS.MX.plans.starter.monthlyMinor), { exact: true })).toBeVisible();
  expect(starter).toHaveAttribute("href", "/signup?path=property_manager&plan=starter&country=MX&period=monthly&lang=es-MX");
});

it("labels the Spanish comparison navigation and keeps approved English commercial content language marked", async () => {
  render(await PricingPage({ searchParams: Promise.resolve({ lang: "es-MX" }) }));
  const comparison = screen.getByRole("region", { name: "Comparación de funciones de los planes, con desplazamiento horizontal" });
  expect(comparison).toHaveAttribute("tabindex", "0");
  const table = within(comparison).getByRole("table", { name: "Comparación de funciones de los planes Free, Starter, Growth y Pro" });
  expect(within(table).getByRole("columnheader", { name: "Función" })).toBeVisible();
  expect(within(table).getByRole("rowheader", { name: "Active units" }).closest("[lang]")).toHaveAttribute("lang", "en");
  expect(screen.getByText("Growth trial", { exact: true })).toHaveAttribute("lang", "en");
  expect(screen.getByText("Trial", { exact: true }).closest("[lang]")).toHaveAttribute("lang", "en");
});

it.each([
  { country: ["MX", "CA"], period: ["annual", "monthly"], lang: ["es-MX", "en-US"], path: ["property_manager", "self_managing"] },
  { country: "GB", period: "weekly", lang: "fr-CA", path: "unknown" },
])("does not take unrecognized or ambiguous URL selections as acquisition state", async (params) => {
  render(await PricingPage({ searchParams: Promise.resolve(params) }));
  expect(within(billing()).getByRole("button", { name: "Monthly" })).toHaveAttribute("aria-pressed", "true");
  expect(within(countries()).getByRole("button", { name: "United States" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("link", { name: "Start with Pro" })).toHaveAttribute("href", "/signup?plan=pro&country=US&period=monthly");
  expect(screen.getByRole("link", { name: "See the landlord workflow" })).toHaveAttribute("href", "/landlords");
});
