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
});

it("restores the Canadian annual selection and carries Spanish into the newly selected plan without an old intent", async () => {
  render(await PricingPage({ searchParams: Promise.resolve({
    country: "CA", period: "annual", lang: "es-MX", path: "property_manager", intent: "stale", plan: "pro", token_hash: "discard",
  }) }));
  expect(within(billing()).getByRole("button", { name: "Annual" })).toHaveAttribute("aria-pressed", "true");
  expect(within(countries()).getByRole("button", { name: "Canada" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Prices are shown in CAD from the Canada price book.", { exact: false })).toBeVisible();
  expect(screen.getByText(formatPrice(PRICE_BOOKS.CA, PRICE_BOOKS.CA.plans.starter.annualMinor), { exact: true })).toBeVisible();
  const starter = screen.getByRole("link", { name: "Start with Starter" });
  expect(starter).toHaveAttribute("href", "/signup?path=property_manager&plan=starter&country=CA&period=annual&lang=es-MX");
  fireEvent.click(within(billing()).getByRole("button", { name: "Monthly" }));
  expect(starter).toHaveAttribute("href", "/signup?path=property_manager&plan=starter&country=CA&period=monthly&lang=es-MX");
});

it.each([
  { country: ["MX", "CA"], period: ["annual", "monthly"], lang: ["es-MX", "en-US"], path: ["property_manager", "self_managing"] },
  { country: "GB", period: "weekly", lang: "fr-CA", path: "unknown" },
])("does not take unrecognized or ambiguous URL selections as acquisition state", async (params) => {
  render(await PricingPage({ searchParams: Promise.resolve(params) }));
  expect(within(billing()).getByRole("button", { name: "Monthly" })).toHaveAttribute("aria-pressed", "true");
  expect(within(countries()).getByRole("button", { name: "United States" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("link", { name: "Start with Pro" })).toHaveAttribute("href", "/signup?plan=pro&country=US&period=monthly");
});
