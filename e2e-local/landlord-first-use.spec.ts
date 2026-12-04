import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const databaseUrl = process.env.CRECY_LANDLORD_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";

function databaseRead(sql: string): unknown {
  if (new URL(databaseUrl).hostname !== "127.0.0.1"
    || new URL(apiOrigin).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Landlord browser fixtures require the selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("PG")) delete env[name];
  }
  return JSON.parse(execFileSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", databaseUrl, "-c", sql], {
    encoding: "utf8", env, timeout: 10_000, stdio: ["ignore", "pipe", "pipe"],
  }));
}

function assertNarrow(page: Page) {
  return expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
}

test("a confirmed landlord resumes private setup on another mobile browser without publishing or starting tenancy", async ({ browser, baseURL }, testInfo) => {
  expect(new URL(baseURL!).origin).toBe("http://127.0.0.1:3227");
  expect(databaseRead("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const nonce = randomUUID().slice(0, 12);
  const email = `landlord-first-use-${nonce}@example.invalid`;
  const password = `local-fixture-${randomUUID()}`;
  const workspaceName = `Landlord setup fixture ${nonce}`;
  const slug = `local-rentals-${nonce}`;
  const spaceName = "Basement apartment fixture";
  const address = "21 Synthetic Crescent";
  const admin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const seeded = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (seeded.error || !seeded.data.user?.email_confirmed_at) throw new Error("Could not seed the confirmed local landlord identity.");
  const actor = seeded.data.user.id;
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);

  const firstBrowser = await browser.newContext({ viewport: { width: 320, height: 740 }, baseURL });
  const secondBrowser = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const first = await firstBrowser.newPage();
  const second = await secondBrowser.newPage();
  async function signIn(page: Page) {
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(/\/onboarding\/organization\?path=self_managing/, { timeout: 30_000 });
  }

  try {
    await test.step("start the landlord journey and save workspace inputs at 320px", async () => {
      await first.goto("/landlords");
      await first.getByRole("link", { name: "Set up my rental" }).first().click();
      await expect(first.getByRole("heading", { name: "Create your landlord account" })).toBeVisible();
      await first.getByRole("link", { name: "Sign in", exact: true }).click();
      await signIn(first);
      await expect(first.locator("#customerPath")).toHaveValue("self_managing");
      await first.getByLabel("Workspace name").fill(workspaceName);
      await first.getByLabel("Workspace identifier").fill(slug);
      await first.locator("#headquartersCountryCode").selectOption("CA");
      await expect(first.locator("#defaultLocale")).toHaveValue("en-CA");
      await expect(first.locator("#defaultTimeZone")).toHaveValue("America/Toronto");
      await assertNarrow(first);
      await first.getByRole("button", { name: "Save workspace draft" }).click();
      await expect(first.getByRole("status").filter({ hasText: "Draft saved" })).toBeVisible();
    });

    await test.step("sign in on a separate 390px context and explicitly accept workspace terms", async () => {
      await second.goto("/login?next=%2Fonboarding%2Flandlord");
      await signIn(second);
      await expect(second.getByLabel("Workspace name")).toHaveValue(workspaceName);
      await expect(second.getByLabel("Workspace identifier")).toHaveValue(slug);
      await expect(second.locator("#headquartersCountryCode")).toHaveValue("CA");
      await expect(second.locator('input[name="acceptedTerms"]')).not.toBeChecked();
      await second.locator('input[name="acceptedTerms"]').check();
      await second.getByRole("button", { name: "Create Crecy workspace" }).click();
      await expect(second).toHaveURL(/\/app\/rentals\/new$/);
      await expect(second.getByRole("heading", { name: "Tell us about your rental" })).toBeVisible();
      await assertNarrow(second);
    });

    await test.step("save the landlord's first goal and a partial private rental", async () => {
      await second.locator("#first-action").selectOption("find_renter");
      await second.getByLabel("Street address").fill(address);
      await second.getByLabel("City", { exact: true }).fill("Toronto");
      await second.getByLabel("State or province").fill("ON");
      await second.getByLabel("Postal code").fill("M5V 3L9");
      await second.getByLabel("Your full legal name or business name").fill("Local Synthetic Operator");
      await second.getByLabel("Rental name, such as Basement apartment").fill(spaceName);
      await second.getByRole("button", { name: "Save rental draft" }).click();
      await expect(second.getByRole("status").filter({ hasText: "Rental draft saved" })).toBeVisible();
      await second.screenshot({ path: testInfo.outputPath("390px-saved-rental-draft.png"), fullPage: true });
    });

    let unitId = "";
    await test.step("resume on the original 320px browser and review before creating private inventory", async () => {
      await first.goto("/app/rentals/new");
      await expect(first.locator("#first-action")).toHaveValue("find_renter");
      await expect(first.getByLabel("Street address")).toHaveValue(address);
      await expect(first.getByLabel("Country", { exact: true })).toHaveValue("CA");
      await expect(first.getByLabel("Property time zone")).toHaveValue("America/Toronto");
      await expect(first.getByLabel("Rental name, such as Basement apartment")).toHaveValue(spaceName);
      for (const space of ["entrance", "kitchen", "bathroom", "laundry"]) {
        await first.getByLabel(`${space} access`).selectOption(space === "laundry" ? "shared" : "private");
      }
      await first.getByRole("button", { name: "Review rental setup" }).click();
      await expect(first.getByRole("heading", { name: "Review before creating" })).toBeVisible();
      await assertNarrow(first);
      await first.screenshot({ path: testInfo.outputPath("320px-private-rental-review.png"), fullPage: true });
      const created = first.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/v1/homeowner-rentals" && response.request().method() === "POST");
      await first.getByRole("button", { name: "Create my rental" }).click();
      const response = await created;
      expect(response.status()).toBe(201);
      const receipt = await response.json();
      unitId = receipt.unitId;
      expect(unitId).toMatch(/^[0-9a-f-]{36}$/);
      expect(receipt.firstAction).toBe("find_renter");
      await expect(first).toHaveURL(new RegExp(`/app/rentals/${unitId}/listing$`));
      await expect(first.getByRole("heading", { name: /Find a renter/ })).toBeVisible();
      await first.goto(`/app/rentals/${unitId}`);
      await expect(first.getByRole("heading", { name: "Prepare your rental listing" })).toBeVisible();
      await expect(first.getByRole("link", { name: "Create shareable listing" })).toBeVisible();
    });

    await test.step("verify the scoped database receipt and absence of unsolicited effects", async () => {
      const readback = databaseRead(`
        select jsonb_build_object(
          'workspacePath', o.customer_path,
          'locale', o.default_locale,
          'confirmedOwner', exists (
            select 1 from public.organization_memberships m join auth.users a on a.id=m.user_id
            where m.organization_id=o.id and m.user_id='${actor}' and m.role_code='org_owner'
              and m.status='active' and a.email_confirmed_at is not null
          ),
          'propertyCountry', p.country_code,
          'propertyTimeZone', p.time_zone,
          'currency', b.functional_currency_code,
          'rentalName', u.unit_code,
          'rentalDraftConsumed', exists (
            select 1 from private.inventory_setup_drafts d where d.organization_id=o.id and d.actor_user_id='${actor}'
              and d.form_kind='rental' and d.receipt->>'unitId'=u.id::text and d.receipt->>'firstAction'='find_renter' and d.fields='{}'::jsonb
          ),
          'signedConsent', (select count(*) from public.consent_records c where c.organization_id=o.id
            and c.user_id='${actor}' and c.status='granted' and c.legal_document_version like 'operator_terms@%privacy_notice@%'),
          'rentalAudit', (select count(*) from audit.audit_events a where a.organization_id=o.id
            and a.actor_user_id='${actor}' and a.resource_id=u.id and a.action_code='homeowner_rental.created'),
          'properties', (select count(*) from public.properties p2 where p2.organization_id=o.id),
          'units', (select count(*) from public.units u2 where u2.organization_id=o.id),
          'listings', (select count(*) from public.rental_listings l where l.organization_id=o.id),
          'tenancies', (select count(*) from public.tenancies t where t.organization_id=o.id),
          'charges', (select count(*) from public.charges c where c.organization_id=o.id),
          'chargeSchedules', (select count(*) from public.charge_schedules s where s.organization_id=o.id),
          'payments', (select count(*) from public.payments p2 where p2.organization_id=o.id),
          'invitations', (select count(*) from public.invitations i where i.organization_id=o.id),
          'notificationJobs', (select count(*) from private.notification_jobs n where n.organization_id=o.id)
        )
        from public.organizations o join public.units u on u.organization_id=o.id and u.id='${unitId}'
        join public.properties p on p.organization_id=o.id and p.id=u.property_id
        join public.accounting_books b on b.organization_id=o.id and b.id=p.accounting_book_id
        where o.slug='${slug}';
      `);
      expect(readback).toMatchObject({
        workspacePath: "self_managing", locale: "en-CA", confirmedOwner: true, propertyCountry: "CA",
        propertyTimeZone: "America/Toronto", currency: "CAD", rentalName: spaceName, rentalDraftConsumed: true,
        signedConsent: 1, rentalAudit: 1, properties: 1, units: 1, listings: 0, tenancies: 0, charges: 0,
        chargeSchedules: 0, payments: 0, invitations: 0, notificationJobs: 0,
      });
      const evidencePath = testInfo.outputPath("landlord-db-readback.json");
      await writeFile(evidencePath, `${JSON.stringify(readback, null, 2)}\n`);
      await testInfo.attach("native landlord readback", { path: evidencePath, contentType: "application/json" });
    });
  } finally {
    await firstBrowser.close();
    await secondBrowser.close();
  }
});
