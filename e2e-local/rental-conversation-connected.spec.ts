import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance } from "./maintenance-fixture";

const endpoint = "/api/v1/rental-conversations";
const entry = "/inquiries/conversation";

test("a verified renter pages real replies and cannot open a neighboring inquiry", async ({ page, request, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://localhost:3189");
  await page.setViewportSize({ width: 320, height: 760 });
  const { org, primaryProperty, sql, read } = await prepareLocalMaintenance();
  const listing = randomUUID();
  const unit = randomUUID();
  const inquiry = randomUUID();
  const neighboringInquiry = randomUUID();
  const neighboringReply = randomUUID();
  const reference = `INQ-${randomBytes(6).toString("hex").toUpperCase()}`;
  const neighboringReference = `INQ-${randomBytes(6).toString("hex").toUpperCase()}`;
  const challenge = randomBytes(32).toString("hex");
  const challengeHash = createHash("sha256").update(challenge).digest("hex");
  const prefix = randomUUID().slice(0, 8);
  const replyId = (number: number) => `${prefix}-0000-4000-8000-${number.toString(16).padStart(12, "0")}`;
  const providerCounters = () => read<Record<string, number>>(`select jsonb_build_object(
    'stripeConnections',(select count(*) from public.provider_connections),
    'paymentWebhooks',(select count(*) from private.provider_webhook_events),
    'billingWebhooks',(select count(*) from private.platform_billing_events),
    'mailEvents',(select count(*) from private.resend_notification_events),
    'notificationDeliveries',(select count(*) from private.notification_deliveries),
    'notificationsQueued',(select count(*) from private.notification_jobs));`);
  const before = providerCounters();
  expect(Object.entries(before).filter(([key]) => key !== "notificationsQueued").map(([, value]) => value)).toEqual([0, 0, 0, 0, 0]);
  sql(`insert into public.units(id,organization_id,property_id,unit_code,unit_type)
      values (${quote(unit)},${org},${quote(primaryProperty)},${quote(`paging-${prefix}`)},'Apartment');
    insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,currency_code,available_on,country_code,status,published_at)
      values (${quote(listing)},${org},${quote(primaryProperty)},${quote(unit)},'Synthetic directory rental',100000,'USD',current_date,'US','published',now());
    insert into public.rental_inquiries(id,organization_id,listing_id,property_id,unit_id,public_reference,first_name,last_name,email,question,status,verified_at)
      values (${quote(inquiry)},${org},${quote(listing)},${quote(primaryProperty)},${quote(unit)},${quote(reference)},'Synthetic','Renter',${quote(`inquiry-${prefix}@example.invalid`)},'Is the synthetic rental available?','open',now()),
       (${quote(neighboringInquiry)},${org},${quote(listing)},${quote(primaryProperty)},${quote(unit)},${quote(neighboringReference)},'Another','Renter',${quote(`neighbor-${prefix}@example.invalid`)},'Private neighboring inquiry','open',now());
    insert into private.rental_prospect_messages(id,organization_id,case_kind,case_id,author_key,body,operation_id,created_at)
      select (${quote(prefix + "-0000-4000-8000-")} || lpad(to_hex(n),12,'0'))::uuid,${org},'inquiry',${quote(inquiry)},
        'renter','Synthetic reply '||n,gen_random_uuid(),now()-make_interval(secs=>101-n) from generate_series(1,101) s(n);
    insert into private.rental_prospect_messages(id,organization_id,case_kind,case_id,author_key,body,operation_id)
      values (${quote(neighboringReply)},${org},'inquiry',${quote(neighboringInquiry)},'renter','Private neighboring reply',gen_random_uuid());
    insert into private.rental_prospect_access(organization_id,case_kind,case_id,challenge_hash,challenge_expires_at)
      values (${org},'inquiry',${quote(inquiry)},${quote(challengeHash)},now()+interval '1 hour');`);

  const referenceURL = `${endpoint}?ref=${reference}`;
  expect((await request.get(referenceURL)).status()).toBe(404);
  await page.goto(`${entry}#token=${challenge}`);
  const opening = page.waitForResponse((response) =>
    new URL(response.url()).pathname === endpoint && response.request().method() === "POST");
  const initial = page.waitForResponse((response) => new URL(response.url()).pathname === endpoint
    && response.request().method() === "GET" && new URL(response.url()).search === `?ref=${reference}`);
  await page.getByRole("button", { name: "Open private conversation" }).click();
  expect((await opening).status()).toBe(200);
  const initialResponse = await initial;
  expect(initialResponse.status()).toBe(200);
  expect(initialResponse.headers()["cache-control"]).toContain("no-store");
  const first = await initialResponse.json() as { reference: string; total: number; nextId: string; messages: { id: string }[] };
  expect(first.reference).toBe(reference);
  expect([first.total, first.messages.length, first.nextId]).toEqual([101, 100, replyId(2)]);
  expect(first.messages.map(({ id }) => id)).toEqual(Array.from({ length: 100 }, (_, index) => replyId(index + 2)));
  await expect(page.getByText("Is the synthetic rental available?", { exact: true })).toBeVisible();
  await expect(page.getByText("Synthetic reply 2", { exact: true })).toBeVisible();
  await expect(page.getByText("Synthetic reply 1", { exact: true })).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe("");

  const olderResponse = page.waitForResponse((response) => new URL(response.url()).pathname === endpoint
    && new URL(response.url()).searchParams.get("before") === first.nextId);
  await page.getByRole("button", { name: "Older replies", exact: true }).press("Enter");
  const older = await olderResponse;
  expect(older.status()).toBe(200);
  const history = await older.json() as { messages: { id: string }[]; nextId: string | null };
  expect([history.messages.map(({ id }) => id), history.nextId]).toEqual([[replyId(1)], null]);
  await expect(page.getByText("Synthetic reply 1", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Older replies", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Latest replies", exact: true }).press("Enter");
  await expect(page.getByText("Synthetic reply 2", { exact: true })).toBeVisible();
  const [wrongReference, foreignCursor] = await Promise.all([
    page.request.get(`${endpoint}?ref=${neighboringReference}`),
    page.request.get(`${referenceURL}&before=${neighboringReply}`),
  ]);
  expect([wrongReference.status(), foreignCursor.status()]).toEqual([404, 404]);
  expect(await wrongReference.text()).not.toContain("Private neighboring inquiry");
  expect(await foreignCursor.text()).not.toContain("Private neighboring reply");
  const retained = read<{ messages: number; neighbor: number; sessions: number }>(`select jsonb_build_object(
    'messages',(select count(*) from private.rental_prospect_messages where organization_id=${org} and case_id=${quote(inquiry)}),
    'neighbor',(select count(*) from private.rental_prospect_messages where organization_id=${org} and case_id=${quote(neighboringInquiry)}),
    'sessions',(select count(*) from private.rental_prospect_access where organization_id=${org}
      and case_id=${quote(inquiry)} and session_hash is not null));`);
  expect(retained).toEqual({ messages: 101, neighbor: 1, sessions: 1 });
  expect(providerCounters()).toEqual(before);
  await testInfo.attach("rental-conversation-live-readback", {
    contentType: "application/json",
    body: JSON.stringify({ inquiryId: inquiry, initialTotal: first.total, pages: [first.messages.length, history.messages.length],
      cursor: first.nextId, recoveredOldestReplyId: history.messages[0].id, sessionRedeemed: retained.sessions === 1,
      unrelatedReferenceDenied: wrongReference.status() === 404, unrelatedCursorDenied: foreignCursor.status() === 404,
      exactRetainedMessageCounts: [retained.messages, retained.neighbor], providerCountersUnchanged: true }),
  });
});
