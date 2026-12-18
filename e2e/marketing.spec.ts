import { test, expect, type Page } from "@playwright/test";

// The public launch surface, exercised in the browser at both a phone width and a desktop width.
//
// Two classes of defect are only findable here: a layout that overflows horizontally (which no unit
// test can see, and which makes a marketing page feel broken on the device most visitors use), and a
// navigation link that 404s. Both are checked on every public route rather than on a sample.

const ROUTES = ["/", "/product", "/landlords", "/pricing", "/crecy-living", "/security", "/pilot", "/legal"] as const;

const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1440, height: 900 };

async function assertRenders(page: Page, path: string) {
  const response = await page.goto(path, { waitUntil: "domcontentloaded" });
  expect(response?.status(), `${path} responded ${response?.status()}`).toBeLessThan(400);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("body")).not.toContainText("Application error");
}

/**
 * The horizontal-overflow check.
 *
 * `scrollWidth > clientWidth` on the document element is the browser's own statement that the page is
 * wider than the viewport. A tolerance of 1px absorbs sub-pixel rounding on fractional device widths;
 * anything more is a real overflow, and the assertion names the widest offending element so the failure
 * is actionable rather than "something is too wide".
 */
async function assertNoHorizontalOverflow(page: Page, path: string) {
  const result = await page.evaluate(() => {
    const doc = document.documentElement;
    const overflow = doc.scrollWidth - doc.clientWidth;
    if (overflow <= 1) return { overflow, culprit: null as string | null };
    let culprit: string | null = null;
    let widest = 0;
    for (const element of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      const rect = element.getBoundingClientRect();
      const right = rect.right;
      if (right > doc.clientWidth + 1 && rect.width > widest) {
        widest = rect.width;
        culprit = `${element.tagName.toLowerCase()}.${element.className?.toString().slice(0, 80)}`;
      }
    }
    return { overflow, culprit };
  });
  expect(
    result.overflow,
    `${path} overflows horizontally by ${result.overflow}px (widest offender: ${result.culprit ?? "unknown"})`,
  ).toBeLessThanOrEqual(1);
}

test.describe("public marketing surface", () => {
  test("every public route renders on desktop with no horizontal overflow", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    for (const path of ROUTES) {
      await assertRenders(page, path);
      await assertNoHorizontalOverflow(page, path);
    }
  });

  test("every public route renders on a phone with no horizontal overflow", async ({ page }) => {
    await page.setViewportSize(PHONE);
    for (const path of ROUTES) {
      await assertRenders(page, path);
      await assertNoHorizontalOverflow(page, path);
    }
  });

  test("the root is the marketing page, not a redirect to signup", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    const response = await page.goto("/");
    expect(new URL(page.url()).pathname).toBe("/");
    expect(response?.status()).toBe(200);
    // Anchored on the behaviour, not the headline: the root renders its own h1 and offers signup as
    // a link rather than redirecting to it. Pinning exact copy made this fail for two approved
    // rewordings that never touched what the test exists to protect.
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Start free" }).first()).toBeVisible();
  });

  test("the landlord entry preserves the self-managing signup intent", async ({ page }) => {
    await page.goto("/landlords");
    await page.getByRole("link", { name: "Set up my rental" }).first().click();
    await expect(page).toHaveURL(/\/signup\?path=self_managing$/);
    await expect(page.getByRole("heading", { name: "Create your landlord account" })).toBeVisible();
    await expect(page.locator('input[name="customerPath"]')).toHaveValue("self_managing");
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login?next=%2Fonboarding%2Flandlord",
    );
  });

  test("320px Spanish pricing opens the landlord workflow and an unpriced Spanish signup", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 780 });
    await page.goto("/pricing?country=CA&period=annual&path=property_manager&lang=es-MX");
    await expect(page.getByRole("button", { name: "Canadá", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Anual", exact: true })).toHaveAttribute("aria-pressed", "true");
    const menuToggle = page.locator('label[for="marketing-menu"]');
    const menu = page.locator("#marketing-mobile-menu");
    await menuToggle.click();
    await expect(menu.getByRole("link", { name: "Comenzar gratis", exact: true }))
      .toHaveAttribute("href", "/signup?path=property_manager&lang=es-MX");
    await expect(menu.getByRole("link", { name: "Iniciar sesión", exact: true })).toHaveAttribute("href", "/login?lang=es-MX");
    await menuToggle.click();
    await page.getByRole("link", { name: "Ver cómo funciona para arrendadores", exact: true }).press("Enter");
    await expect(page).toHaveURL("/landlords?lang=es-MX");

    const landlordSignup = page.getByRole("link", { name: "Configurar mi renta", exact: true });
    await expect(landlordSignup).toHaveCount(2);
    for (const link of await landlordSignup.all()) {
      await expect(link).toHaveAttribute("href", "/signup?path=self_managing&lang=es-MX");
      await expect(link).toHaveAttribute("lang", "es-MX");
    }
    const footerSignup = page.locator("footer").getByRole("link", { name: "Comenzar gratis", exact: true });
    await expect(footerSignup).toHaveAttribute("href", "/signup?path=self_managing&lang=es-MX");
    await footerSignup.press("Enter");
    await expect(page).toHaveURL("/signup?path=self_managing&lang=es-MX");
    await expect(page.getByRole("heading", { name: "Crea tu cuenta de arrendador", exact: true })).toBeVisible();
    await expect(page.locator('input[name="customerPath"]')).toHaveValue("self_managing");
    await expect(page.locator('input[name="plan"], input[name="country"], input[name="period"]')).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Iniciar sesión", exact: true }))
      .toHaveAttribute("href", "/login?next=%2Fonboarding%2Flandlord&lang=es-MX");

    await page.goto("/landlords?lang=es-MX&lang=en-US");
    await expect(page.getByRole("link", { name: "Set up my rental", exact: true }).first())
      .toHaveAttribute("href", "/signup?path=self_managing");
    await expect(page.locator("footer").getByRole("link", { name: "Start free", exact: true }))
      .toHaveAttribute("href", "/signup?path=self_managing");
  });

  test("pricing carries country and interval into an accessible signup form", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/pricing");
    await page.getByRole("button", { name: "Canada", exact: true }).click();
    await page.getByRole("button", { name: "Annual", exact: true }).click();
    await page.getByRole("link", { name: "Start with Pro", exact: true }).click();
    await expect(page.getByText("Pro · Canada", { exact: true })).toBeVisible();
    await expect(page.getByText(/CAD \/ year.*plan preference/)).toBeVisible();
    await page.getByLabel("What would you like to manage?").selectOption("property_manager");
    await page.getByLabel("Work email").fill("invalid-email");
    await page.getByLabel("Password", { exact: true }).fill("short");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
    await expect(page.getByLabel("Work email")).toHaveValue("invalid-email");
    await expect(page.getByLabel("Work email")).toHaveAttribute("aria-describedby", "signup-email-error");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-describedby", /signup-password-error/);
  });

  test("desktop navigation reaches the marketing pages", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    for (const [label, path] of [
      ["Product", "/product"],
      ["Landlords", "/landlords"],
      ["Pricing", "/pricing"],
    ] as const) {
      await page.goto("/");
      await page.getByRole("banner").getByRole("link", { name: label, exact: true }).click();
      await page.waitForURL(`**${path}`);
      await expect(page.locator("h1")).toHaveCount(1);
    }
  });

  test("the homepage headline and signup fit the first screen", async ({ page }) => {
    for (const width of [390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");

      const hero = page.locator("main > section").first();
      const lines = await hero.getByRole("heading", { level: 1 }).evaluate((heading) => (
        heading.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(heading).lineHeight)
      ));
      expect(lines, `homepage headline is too tall at ${width}px`).toBeLessThan(3.1);
      await expect(hero.getByRole("link", { name: "Start free" })).toBeInViewport({ ratio: 1 });

      const navigation = page.getByRole("navigation", { name: "Primary", exact: true });
      if (width >= 1024) {
        const linkRows = await navigation.getByRole("link").evaluateAll((links) => (
          new Set(links.map((link) => Math.round(link.getBoundingClientRect().top))).size
        ));
        expect(linkRows, `desktop navigation wraps at ${width}px`).toBe(1);
      } else {
        await expect(navigation).toBeHidden();
      }
    }
  });

  test("the mobile menu opens and its links navigate", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/");
    const mobileNav = page.getByRole("navigation", { name: "Primary mobile" });
    // The menu is a CSS disclosure, so its links exist in the DOM but must not be reachable until it is
    // opened — otherwise a phone visitor gets an invisible tab stop through five links.
    await expect(mobileNav.getByRole("link", { name: "Pricing" })).toBeHidden();
    // The toggle is a <label> wrapping an icon; clicking the label is what a visitor does, and the
    // inner <svg> would otherwise intercept a text-targeted click.
    await page.locator('label[for="marketing-menu"]').click();
    // Public rental discovery is off for the pilot, so "Find rentals" is not in the menu.
    await expect(mobileNav.getByRole("link", { name: "Find rentals" })).toHaveCount(0);
    await expect(mobileNav.getByRole("link", { name: "Pricing" })).toBeVisible();
    await mobileNav.getByRole("link", { name: "Pricing" }).click();
    await page.waitForURL("**/pricing");
    await expect(page.locator("h1")).toHaveCount(1);
  });

  test("the footer exposes the required destinations on every page", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    for (const path of ["/", "/pricing", "/security"]) {
      await page.goto(path);
      const footer = page.locator("footer");
      for (const label of ["Product", "Landlords", "Pricing", "Crecy Living", "Security", "Pilot", "Log in", "Start free", "Legal documents"]) {
        await expect(footer.getByRole("link", { name: label, exact: true }), `${path} footer is missing ${label}`).toBeVisible();
      }
    }
  });
});

test.describe("pricing", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.goto("/pricing");
  });

  test("shows the canonical US monthly prices and switches to annual", async ({ page }) => {
    // These are file 11's numbers. If a generated mock's prices ever reach this page, this fails.
    for (const price of ["$0", "$15", "$49", "$129"]) {
      await expect(page.getByText(price, { exact: true }).first()).toBeVisible();
    }
    await page.getByRole("button", { name: "Annual" }).click();
    for (const price of ["$150", "$490", "$1,290"]) {
      await expect(page.getByText(price, { exact: true }).first()).toBeVisible();
    }
    await expect(page.getByText("2 months free").first()).toBeVisible();
  });

  test("switches price books between the three countries", async ({ page }) => {
    await page.getByRole("button", { name: "Canada" }).click();
    await expect(page.getByText("C$69", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Prices are shown in CAD/)).toBeVisible();

    await page.getByRole("button", { name: "Mexico" }).click();
    await expect(page.getByText("MX$799", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Prices are shown in MXN/)).toBeVisible();

    await page.getByRole("button", { name: "United States" }).click();
    await expect(page.getByText("$49", { exact: true }).first()).toBeVisible();
  });

  test("states the overage rate, the custom-agreement threshold and the 30-day trial", async ({ page }) => {
    await expect(page.getByText(/\$0\.75 per additional active unit per month/)).toBeVisible();
    await expect(page.getByText(/500\+ units/)).toBeVisible();
    await expect(page.getByText(/30-day Growth trial, no card required/).first()).toBeVisible();
  });

  test("discloses how rent money moves", async ({ page }) => {
    await expect(page.getByText(/separate from rent collection/i).first()).toBeVisible();
    await expect(page.getByText(/no transaction or application fee on resident rent/i).first()).toBeVisible();
    await expect(page.getByText(/does not hold resident rent/i).first()).toBeVisible();
  });

  test("the comparison table scrolls inside itself rather than widening the page", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/pricing");
    const wrapper = page.locator("table").locator("xpath=..");
    await expect(wrapper).toHaveCSS("overflow-x", "auto");
    // A scroll container that only a mouse or a touch can move is unusable by keyboard (WCAG 2.1.1),
    // and on a phone scrolling it is the only way to see the Growth and Pro columns at all.
    await expect(wrapper).toHaveAttribute("tabindex", "0");
    await wrapper.focus();
    await expect(wrapper).toBeFocused();
    await assertNoHorizontalOverflow(page, "/pricing (phone, comparison table)");
  });
});

test.describe("indexing policy", () => {
  test("robots.txt blocks the authenticated product and allows the marketing pages", async ({ request }) => {
    const response = await request.get("/robots.txt");
    expect(response.status()).toBe(200);
    const body = await response.text();
    for (const prefix of ["/app", "/owner", "/platform", "/settings", "/home", "/login", "/signup", "/api"]) {
      expect(body, `${prefix} is not disallowed`).toContain(`Disallow: ${prefix}\n`);
    }
    expect(body).toContain("Disallow: /l/\n");
    expect(body).not.toContain("Disallow: /l\n");
    for (const route of ["/product", "/landlords", "/pricing", "/crecy-living", "/security", "/pilot"]) {
      expect(body).not.toContain(`Disallow: ${route}`);
    }
    expect(body).toContain("Sitemap:");
  });

  test("the sitemap lists the public routes and nothing authenticated", async ({ request }) => {
    const response = await request.get("/sitemap.xml");
    expect(response.status()).toBe(200);
    const body = await response.text();
    for (const route of ["/product", "/landlords", "/pricing", "/crecy-living", "/security", "/pilot", "/legal"]) {
      expect(body, `${route} is missing from the sitemap`).toContain(`${route}<`);
    }
    for (const route of ["/app", "/settings", "/platform", "/home<", "/l/"]) {
      expect(body, `${route} should not be in the sitemap`).not.toContain(`${route}<`);
    }
  });

  test("a legal document page carries its own metadata and the public shell", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.goto("/legal");
    await page.getByTestId("legal-link-operator_terms").click();
    await page.waitForURL("**/legal/operator-terms");
    // The legal centre sits inside the marketing shell, so a visitor reading the terms can still reach
    // the rest of the site — and the page must not nest a second <main> inside the layout's.
    await expect(page.locator("header").getByRole("link", { name: "Pricing" })).toBeVisible();
    await expect(page.locator("footer")).toBeVisible();
    await expect(page.locator("main")).toHaveCount(1);
    await expect(page.getByTestId("legal-content-hash")).toContainText("SHA-256");
    const description = await page.locator('meta[name="description"]').getAttribute("content");
    // A draft that reads as binding is the failure the registry exists to prevent, so the state is in
    // the description too — a search result is read out of context by definition.
    expect(description).toMatch(/version .+ effective .+ This version is (published|draft)/i);
    expect(await page.locator('link[rel="canonical"]').getAttribute("href")).toMatch(/\/legal\/operator-terms$/);
  });

  test("each public page carries a unique title, description and canonical", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    const seen = new Map<string, string>();
    for (const path of ["/", "/product", "/landlords", "/pricing", "/crecy-living", "/security", "/pilot"]) {
      await page.goto(path);
      const title = await page.title();
      const description = await page.locator('meta[name="description"]').getAttribute("content");
      const canonicalHref = await page.locator('link[rel="canonical"]').getAttribute("href");
      const ogUrl = await page.locator('meta[property="og:url"]').getAttribute("content");
      expect(title, `${path} has no title`).toBeTruthy();
      expect(description, `${path} has no description`).toBeTruthy();
      expect(canonicalHref, `${path} has no canonical`).toBeTruthy();
      expect(ogUrl, `${path} canonical and og:url disagree`).toBe(canonicalHref);
      expect(seen.has(title), `${path} reuses the title of ${seen.get(title)}`).toBe(false);
      seen.set(title, path);
    }
  });
});

/**
 * The shared header under 200% text-only enlargement.
 *
 * Browsers expose this as "zoom text only": font sizes scale, page zoom does not, so the viewport
 * stays the width it was. Every length in the header is rem-derived, so doubling the root font size
 * reproduces that condition faithfully — and a px-specified length (the wordmark cap) correctly stays
 * put, which is what a real text zoom also does to a logo. Chromium exposes no text-only zoom switch
 * to automation, so this is the closest faithful harness rather than a convenience.
 *
 * These cases stay scoped to the header so a failure names the header rather than the page; the
 * describe below holds the document-level guarantee for the whole family.
 */
const TEXT_ZOOM_PX = 32; // 200% of the 16px root.

async function enlargeText(page: Page) {
  await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, TEXT_ZOOM_PX);
  await page.waitForTimeout(150);
}

async function headerOverflow(page: Page) {
  return page.evaluate(() => {
    // The site header is the banner landmark. A bare `header *` also matches the <header> elements
    // inside the product mock-ups, which are decorative screenshots of the app and legitimately wider
    // than the phone they are drawn on — measuring those reports a failure the real header does not have.
    const banner = document.querySelector<HTMLElement>("body > header, header[class*='sticky']");
    if (!banner) throw new Error("site header (banner) not found");
    const viewport = document.documentElement.clientWidth;
    let worst = 0;
    for (const element of [banner, ...Array.from(banner.querySelectorAll<HTMLElement>("*"))]) {
      const rect = element.getBoundingClientRect();
      if (!rect.width) continue;
      worst = Math.max(worst, Math.round(rect.right - viewport), Math.round(-rect.left));
    }
    return worst;
  });
}

test.describe("shared header at 200% text-only enlargement", () => {
  for (const width of [1440, 1024, 768, 390]) {
    test(`header fits the viewport and keeps every control reachable at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await enlargeText(page);

      expect(await headerOverflow(page), `header exceeds the viewport at ${width}px with doubled text`).toBeLessThanOrEqual(1);

      const header = page.getByRole("banner");
      await expect(header.getByRole("link", { name: "Crecy home" })).toBeVisible();

      // Below the desktop crossover the destinations live behind the disclosure, which must still open.
      const isDesktop = await header.getByRole("navigation", { name: "Primary", exact: true }).isVisible();
      if (!isDesktop) {
        await page.locator('label[for="marketing-menu"]').click();
      }

      for (const label of ["Product", "Landlords", "Pricing", "Sign in", "Start free"]) {
        await expect(header.getByRole("link", { name: label, exact: true }), `${label} unreachable at ${width}px`).toBeVisible();
      }
      const secondaryLinks = isDesktop ? page.getByRole("contentinfo") : header;
      for (const label of ["Crecy Living", "Security", "Pilot"]) {
        await expect(secondaryLinks.getByRole("link", { name: label, exact: true }), `${label} unreachable at ${width}px`).toBeVisible();
      }
    });
  }

  test("the header stays inside the viewport on every public route with doubled text", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    for (const path of ROUTES) {
      await page.goto(path);
      await enlargeText(page);
      expect(await headerOverflow(page), `${path}: header exceeds the viewport with doubled text`).toBeLessThanOrEqual(1);
    }
  });
});

/**
 * The whole public family under the same enlargement.
 *
 * This is the guarantee the header cases cannot make on their own: with text at 200% and the viewport
 * untouched, no public route may push the document sideways. Getting here needed three fixes — display
 * headings allowed to break as a last resort, structural whitespace pinned so padding and gutters stop
 * doubling along with the text, and two components (the price-book toggles, the pilot status register)
 * whose rows could not shrink below their own content.
 *
 * Behavioural on purpose: it asserts that the page does not scroll horizontally and that the route's
 * own content and the header's controls are still on screen — never what any of them say.
 */
test.describe("no public route overflows at 200% text-only enlargement", () => {
  for (const width of [390, 1440]) {
    test(`every public route fits the viewport at ${width}px with doubled text`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const path of ROUTES) {
        await page.goto(path);
        await enlargeText(page);

        const overflow = await page.evaluate(() => {
          const doc = document.documentElement;
          return doc.scrollWidth - doc.clientWidth;
        });
        expect(overflow, `${path} at ${width}px scrolls horizontally with doubled text`).toBeLessThanOrEqual(1);

        // The page must still be a page: its own heading, and a way out of it, remain on screen.
        await expect(page.getByRole("heading", { level: 1 }).first(), `${path}: no visible h1`).toBeVisible();
        await expect(page.getByRole("banner").getByRole("link", { name: "Crecy home" }), `${path}: header lost`).toBeVisible();
      }
    });
  }
});
