import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

test("scoped tour history keeps the exact record when its Current cursor expires", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3278");
  const { admin, predecessor, successor, password, org, primaryProperty, separateProperty, command, read, sql } = await prepareLocalMaintenance();
  const prefix = randomUUID().slice(0, 8);
  const rowId = (number: number) => `${prefix}-0011-4000-8000-${number.toString(16).padStart(12, "0")}`;
  const reference = (number: number) => `TOUR-${(prefix + number.toString(16).padStart(4, "0")).toUpperCase()}`;
  const tie = "2026-11-01T18:00:00.123456Z";
  const oldest = "2026-11-01T18:00:00.123455Z";
  const pathFor = (unitId: string) => `/app/rentals/${unitId}/tours`;

  function createRental(propertyId: string, code: string) {
    const { unitId } = command(admin, `create_unit(${org},${quote(propertyId)},null,${quote(code)},'Apartment',1,1,700,${quote(randomUUID())})`);
    const listingId = randomUUID();
    sql(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,summary,rent_amount_minor,
        currency_code,available_on,country_code) values(${quote(listingId)},${org},${quote(propertyId)},${quote(unitId)},
        'Synthetic tour queue','Fixtures for the verified tour history read path.',120000,'USD',current_date,'US');`);
    return { unitId: String(unitId), propertyId, listingId };
  }

  const rental = createRental(primaryProperty, "TOUR");
  const otherRental = createRental(separateProperty, "OTHER-TOUR");
  const path = pathFor(rental.unitId);
  const oldCurrent = 88;
  const aging = 100;
  const unresolved = 105;
  const oldHistory = 200;

  function seed(target: typeof rental, first: number, count: number, name: string, options: {
    ends?: string; canceled?: boolean; pending?: boolean; firstIsOlder?: boolean;
  } = {}) {
    const { ends, canceled = false, pending = false, firstIsOlder = false } = options;
    const schedule = ends
      ? `${ends},${ends}-interval '30 minutes',0,'2026-11-03T18:00:00Z','Fixture private entrance'`
      : "null,null,null,null,null";
    sql(`insert into public.rental_tour_requests(id,public_reference,organization_id,listing_id,property_id,unit_id,
      first_name,last_name,email,property_time_zone,status,verified_at,confirmed_end_at,confirmed_start_at,
      confirmed_preference_position,confirmed_at,confirmed_meeting_location,renter_change_pending,cancelled_at,created_at)
      select (${quote(prefix + "-0011-4000-8000-")}||lpad(to_hex(i),12,'0'))::uuid,
        'TOUR-'||upper(${quote(prefix)}||lpad(to_hex(i),4,'0')),
        ${org},${quote(target.listingId)},${quote(target.propertyId)},${quote(target.unitId)},${quote(name)},'Visitor',
        i||'.'||${quote(prefix)}||'@tour-history.example.invalid','America/New_York',
        ${ends ? "'confirmed'" : "'requested'"},'2026-11-02T18:00:00Z',
        ${schedule},${pending},${canceled ? "statement_timestamp()-interval '1 day'" : "null"},
        case when i=${first} and ${firstIsOlder} then ${quote(oldest)}::timestamptz else ${quote(tie)}::timestamptz end
      from generate_series(${first},${first + count - 1}) i;`);
  }

  seed(rental, oldCurrent, 1, "Older current", { firstIsOlder: true });
  seed(rental, 110, 18, "Newer current");
  seed(rental, aging, 1, "Boundary", { ends: "statement_timestamp()+interval '1 hour'" });
  seed(rental, unresolved, 1, "Alternatives", { ends: "statement_timestamp()-interval '1 day'", pending: true });
  seed(rental, oldHistory, 20, "Earlier scheduled", { ends: "statement_timestamp()-make_interval(hours=>i)", firstIsOlder: true });
  seed(rental, 220, 1, "Canceled", { canceled: true });
  seed(otherRental, 240, 1, "Other property");

  const footprint = () => read(`begin read only;
    select jsonb_build_object(
      'tours',(select encode(sha256(convert_to(jsonb_agg(to_jsonb(t) order by t.id)::text,'UTF8')),'hex')
        from public.rental_tour_requests t where t.organization_id=${org}),
      'audits',(select count(*) from audit.audit_events where organization_id=${org}),
      'outbox',(select count(*) from private.outbox_events where organization_id=${org}),
      'mailJobs',(select count(*) from private.notification_jobs where organization_id=${org}));
    commit;`);
  const exact = (number: number) => `${path}?ref=${reference(number)}`;
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const outsideContext = await browser.newContext({ baseURL });
  try {
    const [operator, outside] = await Promise.all([context.newPage(), outsideContext.newPage()]);
    await signIn(operator, predecessor.email, password, path);
    await signIn(outside, successor.email, password, pathFor(otherRental.unitId));
    const before = footprint();
    const count = (total: number) => operator.getByText(`${total} in this view`, { exact: true });
    await expect(outside.getByText("1 in this view", { exact: true })).toBeVisible();
    await expect(outside.getByRole("heading", { name: "Other property Visitor" })).toBeVisible();
    await expect(count(21)).toBeVisible();
    await operator.getByRole("link", { name: "History", exact: true }).click();
    await expect(count(21)).toBeVisible();
    await operator.getByRole("link", { name: "Current", exact: true }).click();
    const currentNext = operator.getByRole("link", { name: "Next page", exact: true });
    const heldHref = `${path}?view=open&after=open.${rowId(aging)}`;
    await expect(currentNext).toHaveAttribute("href", heldHref);
    await currentNext.click();
    await expect(count(21)).toBeVisible();
    await expect(operator.getByRole("link", { name: reference(oldCurrent), exact: true })).toHaveAttribute("href", exact(oldCurrent));
    expect(footprint()).toEqual(before);

    // Advance only the isolated fixture window to a near boundary. The live application
    // still evaluates the real server clock, and no tour decision or status is recorded.
    const cutoff = read<string>(`with clock as (select clock_timestamp()+interval '1 second' as ends_at)
      update public.rental_tour_requests t set confirmed_end_at=clock.ends_at,confirmed_start_at=clock.ends_at-interval '30 minutes'
      from clock where t.organization_id=${org} and t.unit_id=${quote(rental.unitId)}
        and t.id=${quote(rowId(aging))} and t.status='confirmed' and t.confirmed_end_at>clock.ends_at
      returning to_json(t.confirmed_end_at);`);
    const afterCutoff = footprint();
    await expect.poll(() => read<boolean>(`select to_json(clock_timestamp()>=${quote(cutoff)}::timestamptz);`), {
      timeout: 8_000, intervals: [150, 250, 500],
    }).toBe(true);

    await operator.goto(heldHref);
    const restart = operator.getByRole("link", { name: "Return to the first page", exact: true });
    await expect(operator.getByRole("alert").filter({ hasText: "This tour page is no longer available." })).toBeVisible();
    await expect(restart).toHaveAttribute("href", `${path}?view=open`);
    await restart.click();
    await expect(count(20)).toBeVisible();
    await expect(operator.getByRole("link", { name: reference(aging), exact: true })).toHaveCount(0);
    await expect(operator.locator(`#tour-${reference(unresolved)}`)).toContainText("New times proposed");

    await operator.getByRole("link", { name: "History", exact: true }).click();
    await expect(count(22)).toBeVisible();
    await expect(operator.getByRole("link", { name: reference(oldHistory), exact: true })).toHaveCount(0);
    await operator.getByRole("link", { name: "Next page", exact: true }).click();
    await expect(count(22)).toBeVisible();
    await expect(operator.getByRole("link", { name: reference(aging), exact: true })).toHaveAttribute("href", exact(aging));
    const older = operator.getByRole("link", { name: reference(oldHistory), exact: true });
    await expect(older).toHaveAttribute("href", exact(oldHistory));
    await older.click();
    const exactTour = operator.locator(`#tour-${reference(oldHistory)}`);
    await expect(exactTour.getByText("Scheduled time ended", { exact: true })).toBeVisible();
    await expect(exactTour.getByText("Meeting location: Fixture private entrance", { exact: true })).toBeVisible();
    await expect(exactTour.getByRole("button", { name: "Cancel tour", exact: true })).toHaveCount(0);

    await outside.goto(exact(oldHistory));
    await expect(outside.getByRole("heading", { name: "404" })).toBeVisible();
    await expect(outside.getByText("Meeting location: Fixture private entrance", { exact: true })).toHaveCount(0);
    expect(footprint()).toEqual(afterCutoff);
    await testInfo.attach("verified-tour-history-scope-cursor", { contentType: "application/json", body: JSON.stringify({
      unitId: rental.unitId, agingTourId: rowId(aging), olderHistoryReference: reference(oldHistory), cutoff, heldHref,
      currentBefore: 21, currentAfter: 20, historyBefore: 21, historyAfter: 22,
      authorizedExactHistory: true, unresolvedChangeRetained: true, deniedOtherProperty: true, readSideEffects: false,
    }) });
  } finally {
    await Promise.all([context.close(), outsideContext.close()]);
  }
});
