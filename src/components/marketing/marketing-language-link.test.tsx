import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MarketingLanguageLink } from "./marketing-language-link";

const { usePathname, useSearchParams } = vi.hoisted(() => ({ usePathname: vi.fn(), useSearchParams: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname, useSearchParams }));
afterEach(cleanup);

function renderAt(pathname: string, query: string) {
  usePathname.mockReturnValue(pathname);
  useSearchParams.mockReturnValue(new URLSearchParams(query));
  return render(<MarketingLanguageLink />);
}

it("offers Spanish on the English pricing page and keeps the pricing choices", () => {
  renderAt("/pricing", "country=CA&period=annual");
  const link = screen.getByRole("link", { name: "Español" });
  expect(link).toHaveAttribute("href", "/pricing?country=CA&period=annual&lang=es-MX");
  expect(link).toHaveAttribute("lang", "es-MX");
});

it("chooses English explicitly so the remembered Spanish does not return", () => {
  renderAt("/landlords", "lang=es-MX");
  expect(screen.getByRole("link", { name: "English" })).toHaveAttribute("href", "/landlords?lang=en-US");
});

it("is absent on pages without Spanish copy", () => {
  const { container } = renderAt("/product", "lang=es-MX");
  expect(container).toBeEmptyDOMElement();
});
