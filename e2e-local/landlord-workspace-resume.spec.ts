import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AuthEntryLocale } from "../src/lib/auth/entry-locale";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";
import { signupResumePath } from "../src/lib/marketing/acquisition";

const databaseUrl = process.env.CRECY_LANDLORD_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

function nativeSql<T>(sql: string, mode: "read only" | "read write" = "read only"): T {
  const database = new URL(databaseUrl);
  if (database.hostname !== "127.0.0.1" || database.protocol !== "postgresql:" || database.pathname !== "/postgres"
    || !database.port || database.search || database.hash || new URL(apiOrigin).hostname !== "127.0.0.1"
    || apiOrigin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) throw new Error("Select the disposable loopback landlord stack.");
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("PG")) delete env[name];
  }
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", databaseUrl, "-f", "-"], {
    env, input: `begin ${mode}; ${sql}\ncommit;`, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Local PostgreSQL fixture query failed: ${result.stderr.trim() || "no response"}`);
  return JSON.parse(result.stdout.trim()) as T;
}

async function activeWorkspace(browserContext: BrowserContext) {
  return (await browserContext.cookies()).find((cookie) => cookie.name === "crecy_active_organization")?.value ?? null;
}

test("a returning landlord verifies the same continuation, explicitly selects the intended workspace and resumes its own draft", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);

  const nonce = randomUUID().slice(0, 12);
  const email = `landlord-resume-${nonce}@example.invalid`;
  const admin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const created = await admin.auth.admin.createUser({
    email, password: `local-fixture-${randomUUID()}`, email_confirm: true,
  });
  if (created.error || !created.data.user?.email_confirmed_at) throw new Error("Could not seed the confirmed synthetic operator.");
  const actor = created.data.user.id;

  async function seedWorkspace(label: string, path: "self_managing" | "property_manager") {
    const name = `Existing ${label} ${nonce}`;
    const slug = `local-resume-${label.toLowerCase()}-${nonce}`;
    const { data, error } = await admin.rpc("create_organization_as_actor", {
      p_actor_user_id: actor, p_display_name: name, p_slug: slug, p_customer_path: path,
      p_headquarters_country_code: "CA", p_default_locale: "en-CA", p_default_time_zone: "America/Toronto",
      p_terms_version: "operator_terms@fixture+privacy_notice@fixture#0123456789abcdef",
      p_idempotency_key: randomUUID(),
    });
    if (error || !data?.organizationId) throw new Error(`Could not seed local workspace ${label}.`);
    const id = String(data.organizationId);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    return { id, name, slug };
  }

  const a = await seedWorkspace("Rental-a", "self_managing");
  const b = await seedWorkspace("Rental-b", "self_managing");
  const professional = await seedWorkspace("Professional", "property_manager");
  const preference = await admin.rpc("create_signup_pricing_intent", {
    p_actor_user_id: actor, p_customer_path: "self_managing", p_plan: "free",
    p_price_book: "CA", p_billing_period: "monthly",
  });
  if (preference.error || typeof preference.data !== "string") throw new Error("Could not prepare the actor-bound landlord continuation.");
  const next = signupResumePath(preference.data, "self_managing");
  const firstDevice = await browser.newContext({ viewport: { width: 1440, height: 960 }, baseURL });
  const secondDevice = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const first = await firstDevice.newPage();
  const second = await secondDevice.newPage();
  const addressA = "18 Synthetic Avenue";
  const addressB = "29 Synthetic Crescent";

  async function verifyContinuation(page: Page, locale: AuthEntryLocale = "en-US") {
    // Mint a one-time credential in local Auth. The test never sends the generated email.
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const hash = data.properties?.hashed_token;
    if (error || !hash || data.user.id !== actor) throw new Error("Could not issue the local verification fixture.");
    const spanish = locale === "es-MX";
    const confirmation = new URLSearchParams({ token_hash: hash, type: "magiclink", next });
    if (spanish) confirmation.set("lang", locale);
    await page.goto(`/auth/confirm?${confirmation}`);
    await expect(page).toHaveURL(`${baseURL}${next}${spanish ? "&lang=es-MX" : ""}`);
    expect(new URL(page.url()).searchParams.has("token_hash")).toBe(false);
    await expect(page.getByText(spanish ? /Plan preferido Free · Canadá · mensual/ : /Plan preference Free · Canada · monthly/)).toBeVisible();
    await page.getByRole("link", { name: spanish ? "Abre tus espacios de trabajo" : "Open workspaces" }).click();
  }

  async function chooseFromLandlordEntry(page: Page, context: BrowserContext, workspace: typeof a, locale: AuthEntryLocale = "en-US") {
    const spanish = locale === "es-MX";
    const query = spanish ? "?lang=es-MX" : "";
    await expect(page).toHaveURL(`${baseURL}/onboarding/landlord${query}`);
    await expect(page.getByRole("heading", { name: spanish ? "Tus espacios de trabajo de rentas" : "Your rental workspaces" })).toBeVisible();
    const choices = page.getByRole("button").filter({ hasText: spanish ? "Espacio de trabajo para rentas propias" : "Self-managing rental workspace" });
    await expect(choices).toHaveCount(2);
    await expect(choices.filter({ hasText: professional.name })).toHaveCount(0);
    expect(await activeWorkspace(context)).toBeNull();
    const choice = choices.filter({ hasText: workspace.name });
    await expect(choice).toHaveAttribute("value", workspace.id);
    await choice.click();
    await expect(page).toHaveURL(`${baseURL}/app/rentals${query}`);
    await expect.poll(() => activeWorkspace(context)).toBe(workspace.id);
  }

  async function saveDraft(page: Page, address: string, goal: "existing_renter" | "find_renter") {
    await page.goto("/app/rentals/new");
    await expect(page.getByLabel("Street address")).toHaveValue("");
    await page.getByLabel("Street address").fill(address);
    await page.locator("#first-action").selectOption(goal);
    await page.getByRole("button", { name: "Save rental draft" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Rental draft saved" })).toBeVisible();
  }

  try {
    await test.step("verify through local Auth and choose rental A explicitly from the exact two landlord workspaces", async () => {
      await verifyContinuation(first);
      await chooseFromLandlordEntry(first, firstDevice, a);
      await saveDraft(first, addressA, "existing_renter");
    });

    await test.step("choose rental B in the workspace switcher and keep its scope through verification", async () => {
      await first.getByTestId(`organization-option-${b.slug}`).click();
      await expect(first.getByTestId("organization-switcher")).toHaveAttribute("data-active-organization-id", b.id);
      await saveDraft(first, addressB, "find_renter");
      await verifyContinuation(first);
      await expect(first).toHaveURL(/\/app\/rentals$/);
      expect(await activeWorkspace(firstDevice)).toBe(b.id);
      await first.goto("/app/rentals/new");
      await expect(first.getByLabel("Street address")).toHaveValue(addressB);
      await expect(first.locator("#first-action")).toHaveValue("find_renter");
    });

    await test.step("verify in Spanish on a fresh phone and reopen only B's saved draft through its rental workspace", async () => {
      await verifyContinuation(second, "es-MX");
      await chooseFromLandlordEntry(second, secondDevice, b, "es-MX");
      const setupLink = second.getByRole("link", { name: "Agrega una renta", exact: true });
      await setupLink.click();
      await expect(second).toHaveURL(`${baseURL}/app/rentals/new?lang=es-MX`);
      await expect(second.getByLabel("Calle y número")).toHaveValue(addressB);
      await expect(second.locator("#first-action")).toHaveValue("find_renter");
      await second.getByRole("link", { name: "Volver a mis rentas", exact: true }).click();
      await expect(second).toHaveURL(`${baseURL}/app/rentals?lang=es-MX`);
      await setupLink.click();
      await expect(second.getByLabel("Calle y número")).toHaveValue(addressB);
      expect(await activeWorkspace(secondDevice)).toBe(b.id);
      await expect.poll(() => second.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(1);
      await second.screenshot({ path: testInfo.outputPath("390px-resumed-workspace-b.png"), fullPage: true });
    });

    await test.step("reject stale B save and create commands after another tab switches to A", async () => {
      const stale = await firstDevice.newPage();
      await stale.goto("/app/rentals/new");
      await expect(stale.getByLabel("Street address")).toHaveValue(addressB);
      await first.getByTestId(`organization-option-${a.slug}`).click();
      await expect(first.getByLabel("Street address")).toHaveValue(addressA);
      await expect.poll(() => activeWorkspace(firstDevice)).toBe(a.id);
      await expect.poll(() => activeWorkspace(secondDevice)).toBe(b.id);

      await stale.getByLabel("Street address").fill("32 Stale Synthetic Lane");
      await stale.getByRole("button", { name: "Save rental draft" }).click();
      await expect(stale.getByRole("alert").filter({ hasText: "Your selected rental workspace changed" })).toBeVisible();
      await stale.getByLabel("City", { exact: true }).fill("Toronto");
      await stale.getByLabel("State or province").fill("ON");
      await stale.getByLabel("Postal code").fill("M5V 3L9");
      await stale.getByLabel("Your full legal name or business name").fill("Synthetic Returning Landlord");
      await stale.getByLabel("Rental name, such as Basement apartment").fill("Stale rental fixture");
      for (const space of ["entrance", "kitchen", "bathroom", "laundry"]) {
        await stale.getByLabel(`${space} access`).selectOption("private");
      }
      await stale.getByRole("button", { name: "Review rental setup" }).click();
      await expect(stale.getByRole("heading", { name: "Review before creating" })).toBeVisible();
      const creation = stale.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/v1/homeowner-rentals" && response.request().method() === "POST");
      await stale.getByRole("button", { name: "Create my rental" }).click();
      expect((await creation).status()).toBe(409);
      await expect(stale.getByRole("alert").filter({ hasText: "Your selected workspace changed" })).toBeVisible();
      await second.reload();
      await expect(second.getByLabel("Calle y número")).toHaveValue(addressB);
      await expect(second.locator("#first-action")).toHaveValue("find_renter");
    });

    await test.step("reload the Spanish rental choices after the selected membership expires", async () => {
      const memberEmail = `landlord-resume-member-${nonce}@example.invalid`;
      const password = `local-fixture-${randomUUID()}`;
      const member = await admin.auth.admin.createUser({ email: memberEmail, password, email_confirm: true });
      if (member.error || !member.data.user?.email_confirmed_at) throw new Error("Could not seed the confirmed synthetic chooser account.");
      const memberId = literal(member.data.user.id);
      const values = [a, b, professional].map(({ id }) => `(${literal(id)},${memberId},'org_admin','active',now()-interval '1 day')`);
      expect(nativeSql<number>(`with inserted as (
        insert into public.organization_memberships(organization_id,user_id,role_code,status,starts_at)
        values ${values.join(",")} returning id) select to_json(count(*)) from inserted;`, "read write")).toBe(3);

      const recovery = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
      try {
        const mobile = await recovery.newPage();
        const chooserPath = "/onboarding/landlord?lang=es-MX";
        await mobile.goto(`/login?${new URLSearchParams({ next: "/onboarding/landlord", lang: "es-MX" })}`);
        await mobile.getByLabel("Correo de trabajo").fill(memberEmail);
        await mobile.getByLabel("Contraseña", { exact: true }).fill(password);
        await mobile.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
        await expect(mobile).toHaveURL(`${baseURL}${chooserPath}`);
        const rentalChoices = mobile.getByRole("button").filter({ hasText: "Espacio de trabajo para rentas propias" });
        await expect(rentalChoices).toHaveCount(2);
        const expiredChoice = rentalChoices.filter({ hasText: b.name });
        await expect(expiredChoice).toHaveAttribute("value", b.id);
        expect(await activeWorkspace(recovery)).toBeNull();

        expect(nativeSql<number>(`with expired as (
          update public.organization_memberships set ends_at=now()-interval '1 second'
          where user_id=${memberId} and organization_id=${literal(b.id)} and role_code='org_admin'
            and status='active' and ends_at is null returning id) select to_json(count(*)) from expired;`, "read write")).toBe(1);
        const remainingMemberships = nativeSql<number>(`select to_json(count(*)) from public.organization_memberships
          where user_id=${memberId} and status='active' and starts_at<=now() and (ends_at is null or ends_at>now());`);
        expect(remainingMemberships).toBe(2);
        await expiredChoice.press("Enter");
        const feedback = mobile.getByRole("alert").filter({ hasText: "El espacio de trabajo de rentas seleccionado no está disponible." });
        await expect(feedback).toBeFocused();
        await expect(mobile).toHaveURL(`${baseURL}${chooserPath}`);
        expect(await activeWorkspace(recovery)).toBeNull();

        const reload = feedback.getByRole("link", { name: "Vuelve a cargar tus espacios de rentas", exact: true });
        await expect(reload).toHaveAttribute("href", chooserPath);
        const fresh = mobile.waitForRequest((request) => request.isNavigationRequest() && request.method() === "GET"
          && request.url() === `${baseURL}${chooserPath}`);
        await reload.press("Enter");
        await fresh;
        await expect(feedback).toHaveCount(0);
        await expect(rentalChoices).toHaveCount(1);
        await expect(rentalChoices.filter({ hasText: a.name })).toBeVisible();
        await expect(expiredChoice).toHaveCount(0);
        expect(await activeWorkspace(recovery)).toBeNull();

        await testInfo.attach("landlord stale workspace choice recovery", { contentType: "application/json",
          body: JSON.stringify({ locale: "es-MX", viewportWidth: 390, remainingMemberships, expiredChoiceRejected: true,
            focusedRecovery: true, noFallbackSelection: true, exactReload: true, visibleRentalChoicesAfterReload: 1 }) });
      } finally {
        await recovery.close();
      }
    });

    const evidence = nativeSql<Record<string, unknown>>(`
      select jsonb_build_object(
        'actorOwnsThreeWorkspaces', (select count(*) from public.organization_memberships m where m.user_id=${literal(actor)}::uuid
          and m.organization_id in (${[a.id,b.id,professional.id].map(literal).join(",")}) and m.status='active' and m.role_code='org_owner')=3,
        'aDraft', jsonb_build_object('revision', da.revision,'address', da.fields->>'addressLine1','goal', da.fields->>'firstAction'),
        'bDraft', jsonb_build_object('revision', db.revision,'address', db.fields->>'addressLine1','goal', db.fields->>'firstAction'),
        'noRentalWrites', not exists(select 1 from public.units u where u.organization_id in (${[a.id,b.id].map(literal).join(",")})),
        'noDraftReceipt', da.receipt is null and db.receipt is null
      )
      from private.inventory_setup_drafts da cross join private.inventory_setup_drafts db
      where da.actor_user_id=${literal(actor)}::uuid and db.actor_user_id=da.actor_user_id
        and da.organization_id=${literal(a.id)}::uuid and db.organization_id=${literal(b.id)}::uuid
        and da.form_kind='rental' and db.form_kind='rental';
    `);
    expect(evidence).toMatchObject({
      actorOwnsThreeWorkspaces: true, aDraft: { revision: 1, address: addressA, goal: "existing_renter" },
      bDraft: { revision: 1, address: addressB, goal: "find_renter" }, noRentalWrites: true, noDraftReceipt: true,
    });
    const path = testInfo.outputPath("landlord-workspace-resume-readback.json");
    await writeFile(path, `${JSON.stringify(evidence, null, 2)}\n`);
    await testInfo.attach("native landlord resume readback", { path, contentType: "application/json" });
  } finally {
    await firstDevice.close();
    await secondDevice.close();
  }
});
