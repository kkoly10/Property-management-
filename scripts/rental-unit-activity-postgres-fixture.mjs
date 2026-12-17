import { createHash, randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";

export const activityTie = "2026-11-20T17:25:31.123456Z";
const earlierActivity = "2026-11-20T17:25:31.123455Z";
export const privateActivityText = "Private synthetic prospect data";

export const activityKey = (source, id) => createHash("sha256")
  .update(`crecy:rental-activity:v1:${source}:${id}`).digest("hex");

/**
 * @param {(statement: string) => unknown} run Disposable fixture database only.
 * @param {{ organizationId: string, propertyId: string, unitId: string }} rental
 */
export function seedRentalTourActivity(run, { organizationId, propertyId, unitId }) {
  const [listing, tour, prefix] = Array.from({ length: 3 }, () => randomUUID());
  const org = quote(organizationId);
  const reference = `TOUR-${tour.replaceAll("-", "").slice(0, 12).toUpperCase()}`;
  run(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,
      currency_code,available_on,country_code)
    values(${quote(listing)},${org},${quote(propertyId)},${quote(unitId)},'Synthetic activity',120000,'USD',current_date,'US');
    insert into public.rental_tour_requests(id,organization_id,listing_id,property_id,unit_id,public_reference,
      first_name,last_name,email,property_time_zone,status,verified_at)
    values(${quote(tour)},${org},${quote(listing)},${quote(propertyId)},${quote(unitId)},${quote(reference)},
      'Activity','Visitor',${quote(`${tour}@example.invalid`)},'America/New_York','requested',now());`);

  const id = (number) => `${prefix.slice(0, 24)}${number.toString(16).padStart(12, "0")}`;
  const eventKey = (number) => activityKey("outbox", id(number));
  function append(first, last, { earlier = false } = {}) {
    const rows = Array.from({ length: last - first + 1 }, (_, index) => `(${quote(id(first + index))},${org},
      ${quote(earlier ? "rental_tour.rescheduled" : "rental_tour.confirmed")},'rental_tour',${quote(tour)},gen_random_uuid(),
      jsonb_build_object('privateFixtureText',${quote(privateActivityText)}::text),${quote(earlier ? earlierActivity : activityTie)})`);
    run(`insert into private.outbox_events(id,organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload,occurred_at)
      values ${rows.join(",")};`);
  }
  return { tour, reference, id, eventKey, append };
}
