import { expect, test } from "@playwright/test";

test("the renter opens a private conversation explicitly and a different link clears the old view", async ({ page }) => {
  const firstToken = "a".repeat(64);
  const secondToken = "b".repeat(64);
  const firstReference = "INQ-111111111111";
  const secondReference = "TOUR-222222222222";
  const entry = "/inquiries/conversation";
  let opened: string | null = null;
  let opens = 0;
  let sent = false;
  await page.setViewportSize({ width: 320, height: 720 });
  await page.route("**/api/v1/rental-conversations**", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const input = request.postDataJSON();
      if (input.action === "open") {
        opens += 1;
        opened = input.token === firstToken ? firstReference : secondReference;
        return route.fulfill({ json: { reference: opened } });
      }
      expect(input).toMatchObject({ action: "reply", reference: secondReference, body: "Thank you for confirming." });
      sent = true;
    } else {
      expect(new URL(request.url()).searchParams.get("ref")).toBe(opened);
    }
    return route.fulfill({ json: {
      reference: opened,
      canReply: true,
      originalQuestion: opened === firstReference ? "Is water included?" : null,
      total: sent ? 1 : 0,
      nextId: null,
      messages: sent ? [{
        id: "11111111-1111-4111-8111-111111111111", author: "renter", body: "Thank you for confirming.",
        createdAt: "2026-11-23T12:00:00Z",
      }] : [],
    } });
  });

  await page.goto(`${entry}#token=${firstToken}`);
  const open = page.getByRole("button", { name: "Open private conversation" });
  await expect(open).toBeVisible();
  expect(opens).toBe(0);
  await open.press("Enter");
  await expect(page.getByText("Is water included?")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?ref=${firstReference}$`));
  await page.reload();
  await expect(page.getByText("Is water included?")).toBeVisible();

  await page.evaluate((token) => { window.location.hash = `token=${token}`; }, secondToken);
  await expect(open).toBeVisible();
  await expect(page.getByText("Is water included?")).toHaveCount(0);
  expect(opens).toBe(1);
  await open.click();
  await expect(page.getByText(secondReference)).toBeVisible();
  await page.getByRole("textbox", { name: "Reply in Crecy" }).fill("Thank you for confirming.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Thank you for confirming.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("a verified renter proposes new times without moving the confirmed tour, then cancels it", async ({ page }) => {
  const reference = "TOUR-222222222222";
  const start = "2026-12-10T20:00:00Z";
  let tour = { version: 4, status: "confirmed", timeZone: "America/New_York", confirmedStartAt: start as string | null,
    meetingLocation: "Meet by the side gate" as string | null, canManage: true, changePending: false, preferences: [] as string[] };
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/v1/rental-conversations**", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: { reference, canReply: tour.status !== "cancelled", originalQuestion: null, messages: [], total: 0, nextId: null, tour } });
    }
    const input = route.request().postDataJSON();
    expect(input.reference).toBe(reference);
    expect(input.version).toBe(tour.version);
    if (input.action === "tour-reschedule") {
      expect(input.preferences).toEqual(["2026-12-12T13:00"]);
      tour = { ...tour, version: tour.version + 1, changePending: true, preferences: ["2026-12-12T18:00:00Z"] };
    } else {
      expect(input.action).toBe("tour-cancel");
      tour = { ...tour, version: tour.version + 1, status: "cancelled", confirmedStartAt: null,
        meetingLocation: null, canManage: false, changePending: false };
    }
    return route.fulfill({ json: { tour } });
  });

  await page.goto(`/inquiries/conversation?ref=${reference}`);
  await expect(page.getByText("Meet by the side gate")).toBeVisible();
  await page.getByRole("button", { name: "Propose new times" }).click();
  await page.getByLabel("First choice").fill("2026-12-12T13:00");
  await page.getByRole("button", { name: "Send times to landlord" }).click();
  await expect(page.getByText(/current appointment stays confirmed/)).toBeVisible();
  await expect(page.getByText("Meet by the side gate")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel tour" }).click();
  await expect(page.getByText("Your tour is canceled.")).toBeVisible();
  await expect(page.getByText("Meet by the side gate")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("older rental replies follow the server cursor at the first-page boundary", async ({ page }) => {
  const reference = "INQ-111111111111";
  const entry = `/inquiries/conversation?ref=${reference}`;
  const reply = (number: number) => ({
    id: `12000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    author: "renter",
    body: `Fixture reply ${number}`,
    createdAt: "2026-11-23T12:00:00Z",
  });
  const messages = Array.from({ length: 100 }, (_, index) => reply(index + 2));
  let total = 100;
  let olderReads = 0;
  await page.route("**/api/v1/rental-conversations**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("ref")).toBe(reference);
    if (query.has("before")) {
      expect(total).toBe(101);
      expect(query.get("before")).toBe(reply(2).id);
      olderReads += 1;
      return route.fulfill({ json: { messages: [reply(1)], nextId: null } });
    }
    return route.fulfill({ json: { reference, canReply: true, originalQuestion: null,
      messages, total, nextId: total === 101 ? reply(2).id : null } });
  });

  const firstVisible = page.getByText(reply(2).body, { exact: true });
  const older = page.getByRole("button", { name: "Older replies", exact: true });
  await page.goto(entry);
  await expect(firstVisible).toBeVisible();
  await expect(older).toHaveCount(0);
  expect(olderReads).toBe(0);

  total = 101;
  await page.reload();
  await expect(firstVisible).toBeVisible();
  await older.press("Enter");
  await expect(page.getByText(reply(1).body, { exact: true })).toBeVisible();
  await expect(older).toHaveCount(0);
  expect(olderReads).toBe(1);

  await page.getByRole("button", { name: "Latest replies", exact: true }).press("Enter");
  await expect(firstVisible).toBeVisible();
  await expect(older).toBeVisible();
});
