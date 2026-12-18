import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";

const { usePathname, useSearchParams } = vi.hoisted(() => ({ usePathname: vi.fn(), useSearchParams: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname, useSearchParams }));
afterEach(cleanup);

function renderPublicAccountLinks(pathname: string, query: string) {
  usePathname.mockReturnValue(pathname);
  useSearchParams.mockReturnValue(new URLSearchParams(query));
  return render(<><SiteHeader /><SiteFooter /></>);
}

it.each([
  { pathname: "/pricing", type: "property_manager", query: "path=property_manager&country=CA&period=annual&plan=pro" },
  { pathname: "/landlords", type: "self_managing", query: "path=property_manager" },
])("keeps the Spanish $type choice on public account links without choosing a plan", ({ pathname, type, query }) => {
  const { container } = renderPublicAccountLinks(pathname, `${query}&lang=es-MX&intent=discard&token_hash=discard&next=%2Fother`);

  const signup = screen.getAllByRole("link", { name: "Comenzar gratis" });
  const signIn = screen.getAllByRole("link", { name: "Iniciar sesión" });
  expect(signup).toHaveLength(3);
  expect(signIn).toHaveLength(3);
  for (const link of signup) {
    expect(link).toHaveAttribute("href", `/signup?path=${type}&lang=es-MX`);
    expect(link).toHaveAttribute("lang", "es-MX");
  }
  for (const link of signIn) {
    expect(link).toHaveAttribute("href", "/login?lang=es-MX");
    expect(link).toHaveAttribute("lang", "es-MX");
  }
  expect(container.querySelectorAll('header a[data-slot="button"][lang="es-MX"]')).toHaveLength(4);
});

it("opens generic English account entry when language and pricing path are ambiguous", () => {
  renderPublicAccountLinks("/pricing", "lang=es-MX&lang=en-US&path=property_manager&path=self_managing");

  for (const link of screen.getAllByRole("link", { name: "Start free" })) {
    expect(link).toHaveAttribute("href", "/signup");
  }
  for (const link of screen.getAllByRole("link", { name: /^(Sign in|Log in)$/ })) {
    expect(link).toHaveAttribute("href", "/login");
  }
});

it("keeps generic account entry on the other public pages", () => {
  renderPublicAccountLinks("/product", "lang=es-MX&path=self_managing");

  for (const link of screen.getAllByRole("link", { name: "Start free" })) {
    expect(link).toHaveAttribute("href", "/signup");
  }
  expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
});

it("sends residents and owners to their own portal sign-in", () => {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.crecyos.com");
  vi.stubEnv("NEXT_PUBLIC_LIVING_ROOT_DOMAIN", "crecyliving.com");
  try {
    renderPublicAccountLinks("/product", "");
    for (const link of screen.getAllByRole("link", { name: "Resident sign-in" })) {
      expect(link).toHaveAttribute("href", "https://crecyliving.com/login?next=%2Fhome");
    }
    for (const link of screen.getAllByRole("link", { name: "Owner sign-in" })) {
      expect(link).toHaveAttribute("href", "https://owner.crecyos.com/login?next=%2Fowner");
    }
    expect(screen.getAllByRole("link", { name: "Resident sign-in" })).toHaveLength(2);
  } finally {
    vi.unstubAllEnvs();
  }
});
