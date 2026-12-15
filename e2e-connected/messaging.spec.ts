import { test, expect } from "@playwright/test";

// Connected-mode E2E — messaging (resident <-> operator, one auto-provisioned conversation).
// Resident sends a message; operator reads it and replies; resident sees the reply.
// E2E_CONV_ID is the operator_resident conversation id (provisioned by sync_relationship_conversation).
const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;
const RES_EMAIL = process.env.E2E_RESIDENT_EMAIL;
const RES_PASSWORD = process.env.E2E_RESIDENT_PASSWORD;
const CONV = process.env.E2E_CONV_ID;
const CONFIGURED = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && EMAIL && PASSWORD && RES_EMAIL && RES_PASSWORD && CONV);
test.skip(!CONFIGURED, "Set connected env + resident creds + E2E_CONV_ID to run the messaging leg.");

test.describe.configure({ mode: "serial" });

const FROM_RESIDENT = `Resident ping ${String(Date.now()).slice(-6)}`;
const FROM_OPERATOR = `Operator reply ${String(Date.now()).slice(-6)}`;
let residentMessageId: string;
let operatorMessageId: string;

async function signIn(page: import("@playwright/test").Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
}

async function sendMessage(page: import("@playwright/test").Page, text: string) {
  const box = page.getByRole("textbox", { name: /Message/i });
  await box.fill(text);
  const sent = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api/v1/conversations/${CONV}/messages`);
  await page.getByRole("button", { name: /^Send$/ }).click();
  // The thread only clears the textarea on a persisted send (router.refresh re-renders the
  // server messages); on failure it keeps the text and shows an error alert. Assert the
  // cleared textarea + the rendered message bubble so a failed send cannot false-pass.
  await expect(box).toHaveValue("", { timeout: 30_000 });
  await expect(page.locator("p", { hasText: text })).toBeVisible();
  const response = await sent;
  expect(response.status()).toBe(201);
  const receipt = await response.json() as { messageId: string };
  expect(receipt.messageId).toMatch(/^[0-9a-f-]{36}$/);
  return receipt.messageId;
}

async function openMessageNotification(page: import("@playwright/test").Page, messagesPath: string, messageId: string, text: string) {
  await page.goto(messagesPath);
  await page.getByRole("link", { name: "Message notifications", exact: true }).click();
  const notices = page.getByRole("list", { name: "Received message notifications" });
  const anchor = `message-${messageId}`;
  const exactDestination = `${messagesPath}/${CONV}#${anchor}`;
  const exactLink = notices.locator(`a[href="${exactDestination}"]`);
  await expect(exactLink).toHaveCount(1);
  await expect(notices.getByText(text, { exact: true })).toHaveCount(0);
  await exactLink.click();
  await page.waitForURL((url) => url.pathname === `${messagesPath}/${CONV}` && url.hash === `#${anchor}`);
  await expect(page.locator(`#${anchor}`).getByText(text, { exact: true })).toBeVisible();
}

test("resident confirms a sent message after losing its first receipt", async ({ page }, testInfo) => {
  const locale = "es-MX";
  const threadHref = `/messages/${CONV}?lang=${locale}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, RES_EMAIL!, RES_PASSWORD!, threadHref);
  await page.goto(threadHref);
  const attempts: Array<{ key: string | undefined; body: unknown; status: number; receipt: unknown }> = [];
  await page.route(`**/api/v1/conversations/${CONV}/messages`, async (route) => {
    const request = route.request();
    const response = await route.fetch();
    attempts.push({
      key: request.headers()["idempotency-key"],
      body: request.postDataJSON(),
      status: response.status(),
      receipt: await response.json(),
    });
    // The canonical route has already committed and returned its receipt. Only the
    // browser loses the first response, so confirmation must replay the same operation.
    if (attempts.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });

  const box = page.getByRole("textbox", { name: "Mensaje", exact: true });
  await box.fill(FROM_RESIDENT);
  expect(await box.evaluate((element) => element.closest("[lang]")?.getAttribute("lang"))).toBe(locale);
  await page.getByRole("button", { name: "Enviar", exact: true }).press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "No se pudo confirmar el envío." })).toBeVisible();
  await expect(box).toHaveValue(FROM_RESIDENT);
  await expect(box).toHaveAttribute("readonly", "");

  await page.getByRole("button", { name: "Confirmar envío", exact: true }).press("Enter");
  await expect(box).toHaveValue("");
  await expect(page).toHaveURL(threadHref);
  await expect(page.getByText(FROM_RESIDENT, { exact: true })).toHaveCount(1);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual({
    key: expect.stringMatching(/^[0-9a-f-]{36}$/),
    body: { bodyText: FROM_RESIDENT },
    status: 201,
    receipt: expect.objectContaining({
      conversationId: CONV,
      messageId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      bodyText: FROM_RESIDENT,
    }),
  });
  expect(attempts[1]).toEqual(attempts[0]);
  residentMessageId = (attempts[0].receipt as { messageId: string }).messageId;
  await testInfo.attach("living-message-retry-locale", {
    contentType: "application/json",
    body: JSON.stringify({ locale, viewportWidth: 390, conversationId: CONV, messageId: residentMessageId,
      threadHref, sameOperationAndReceipt: true, upstreamStatuses: attempts.map(({ status }) => status) }),
  });
});

test("operator sees the resident message and replies", async ({ page }) => {
  await signIn(page, EMAIL!, PASSWORD!, `/app/messages/${CONV}`);
  await openMessageNotification(page, "/app/messages", residentMessageId, FROM_RESIDENT);
  operatorMessageId = await sendMessage(page, FROM_OPERATOR);
});

test("resident sees the operator reply", async ({ page }, testInfo) => {
  await signIn(page, RES_EMAIL!, RES_PASSWORD!, `/messages/${CONV}`);
  await openMessageNotification(page, "/messages", operatorMessageId, FROM_OPERATOR);

  const locale = "es-MX";
  const listHref = `/messages?lang=${locale}`;
  const threadHref = `/messages/${CONV}?lang=${locale}`;
  const anchor = `message-${operatorMessageId}`;
  const notificationHref = `${threadHref}#${anchor}`;
  const main = page.getByRole("main");

  await page.goto(listHref);
  await expect(main.getByRole("heading", { name: "Mensajes", exact: true })).toBeVisible();
  const thread = main.locator(`a[href="${threadHref}"]`);
  await expect(thread).toContainText(FROM_OPERATOR);
  await thread.click();
  await expect(page.locator(`#${anchor}`).getByText(FROM_OPERATOR, { exact: true })).toBeVisible();
  const back = main.getByRole("link", { name: "Mensajes", exact: true });
  await expect(back).toHaveAttribute("href", listHref);
  await back.click();

  await main.getByRole("link", { name: "Notificaciones de mensajes", exact: true }).click();
  const notices = main.getByRole("list", { name: "Notificaciones de mensajes recibidas" });
  await expect(notices.getByText(FROM_OPERATOR, { exact: true })).toHaveCount(0);
  const exactNotice = notices.locator(`a[href="${notificationHref}"]`);
  await expect(exactNotice).toHaveCount(1);
  await exactNotice.click();
  await page.waitForURL((url) => url.pathname === `/messages/${CONV}`
    && url.searchParams.get("lang") === locale && url.hash === `#${anchor}`);
  await expect(page.locator(`#${anchor}`).getByText(FROM_OPERATOR, { exact: true })).toBeVisible();
  await back.click();
  await expect(main.getByRole("heading", { name: "Mensajes", exact: true })).toBeVisible();

  await testInfo.attach("living-message-locale-continuity", {
    contentType: "application/json",
    body: JSON.stringify({ locale, conversationId: CONV, messageId: operatorMessageId, listHref, threadHref, notificationHref }),
  });
});
