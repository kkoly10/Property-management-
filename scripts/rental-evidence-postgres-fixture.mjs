import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";

const key = () => quote(randomUUID());
export const rentalEvidenceFixtureChecksum = "a".repeat(64);

export function prepareRentalEvidencePostgresWorkspace(run, worker, label) {
  const [owner, applicant, policy, listing] = Array.from({ length: 4 }, key);
  const slug = `closure-scan-${label}`;
  const email = quote(`${slug}-applicant@example.invalid`);
  run(`insert into auth.users(id,email,email_confirmed_at) values
    (${owner},${quote(`${slug}-owner@example.invalid`)},now()),(${applicant},${email},now());`);
  const { organizationId } = worker(`create_organization_as_actor(${owner},'Synthetic evidence scan workspace',${quote(slug)},
    'self_managing','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()})`);
  const org = quote(organizationId);
  const asOwner = (call, aal = "aal2") => JSON.parse(run(`set role authenticated; set request.jwt.claim.sub=${owner};
    set request.jwt.claim.aal=${quote(aal)}; select public.${call};`));
  const { operatingEntityId, accountingBookId } = asOwner(`create_operating_entity_and_book(${org},'Scan Fixture LLC',
    'Scan Fixture','US','company','USD','Scan Fixture book',${key()})`);
  const { propertyId } = asOwner(`create_property(${org},${quote(operatingEntityId)},${quote(accountingBookId)},'US_NATIONAL',
    'Restricted evidence readiness property','multifamily','20 Fixture Street',null,'Richmond','VA','23220','US','America/New_York',${key()})`);
  const property = quote(propertyId);
  const { unitId } = asOwner(`create_unit(${org},${property},null,'A','Apartment',2,1,800,${key()})`);
  const unit = quote(unitId);
  run(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,currency_code,
    available_on,country_code,status) values(${listing},${org},${property},${unit},'Synthetic listing',100000,'USD',current_date,'US','draft');
    insert into private.rental_application_evidence_policies(id,organization_id,property_id,reviewer_user_id,notice_version,
      notice_text,allowed_document_types,allow_self_reported_score,terminal_retention_days,approved_at,approval_reference,enabled)
    values(${policy},${org},${property},${owner},'fixture-1','Synthetic restricted evidence notice.',array['identity'],false,7,
      now(),'disposable local fixture',true);`);

  function seedPacket(status = "draft") {
    const application = key();
    run(`insert into public.rental_applications(id,public_reference,organization_id,listing_id,property_id,unit_id,
      first_name,last_name,email,desired_move_in_on,listing_title_snapshot,listing_rent_amount_minor,currency_code,
      listing_available_on,status,verified_at) values(${application},'APPLICATION-'||${application}::text,${org},${listing},
      ${property},${unit},'Synthetic','Applicant',${email},current_date+10,'Synthetic listing',100000,'USD',current_date,'submitted',now());
      insert into private.rental_application_evidence_packets(application_id,organization_id,property_id,policy_id,
        reviewer_user_id,applicant_user_id,requirements,status)
      values(${application},${org},${property},${policy},${owner},${applicant},'{"marker":"private-fixture-packet"}',${quote(status)});`);
    return {
      file(fileStatus) {
        const id = key();
        run(`insert into private.rental_application_evidence_files(id,organization_id,application_id,uploader_user_id,
          document_type,object_key,content_type,size_bytes,sha256,status)
          values(${id},${org},${application},${applicant},'identity',format('private-fixture-object/%s',${id}::uuid),
          'application/pdf',32,${fileStatus === "purged" ? "null" : quote(rentalEvidenceFixtureChecksum)},${quote(fileStatus)});`);
        return id;
      },
      close() {
        assert.equal(asOwner(`close_rental_application(${org},${application},1,${key()})`).status, "closed");
        assert.equal(run(`select status from private.rental_application_evidence_packets where application_id=${application};`), "closed");
      },
    };
  }

  return { org, owner, asOwner, seedPacket, readiness: () => asOwner(`get_organization_closure_readiness(${org})`) };
}
