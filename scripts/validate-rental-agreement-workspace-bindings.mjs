import { readFile } from "node:fs/promises";
import { validateFirstTimeAgreementSigning } from "./validate-first-time-agreement-signing.mjs";
import { validateRentalAgreements } from "./validate-rental-agreements.mjs";

export const rentalAgreementWorkspaceBindingMigration = "20261204022750_validate_rental_agreement_workspace_bindings.sql";

const expected = {
  rental_agreement_application_links_workspace_fk: "FOREIGN KEY (organization_id, agreement_id) REFERENCES private.rental_agreements(organization_id, id) ON DELETE RESTRICT",
  rental_agreement_signer_claims_workspace_fk: "FOREIGN KEY (organization_id, agreement_id) REFERENCES private.rental_agreement_application_links(organization_id, agreement_id) ON DELETE RESTRICT",
};

export async function assertRentalAgreementWorkspaceBindingConstraints(db, { assert }) {
  const { rows } = await db.query(`select conname,convalidated,pg_get_constraintdef(oid) as definition
    from pg_constraint where contype='f' and conname in (
      'rental_agreement_application_links_workspace_fk','rental_agreement_signer_claims_workspace_fk',
      'rental_agreement_application_links_agreement_id_fkey','rental_agreement_signer_claims_agreement_id_fkey')`);
  assert(rows.length === 2 && rows.every(({ conname, convalidated, definition }) => convalidated && expected[conname] === definition),
    "The two agreement workspace foreign keys must be validated and retain the application link.");
}

async function retainedBindings(db) {
  const { rows: [snapshot] } = await db.query(`select
    (select count(*)::int from private.rental_agreement_application_links where approved_terms_sha256 is null) as legacy_links,
    (select count(*)::int from private.rental_agreement_signer_claims) as slots,
    (select count(*)::int from private.rental_agreement_filings) as filings,
    encode(sha256(convert_to(jsonb_build_array(
      (select jsonb_agg(to_jsonb(a) order by a.id) from private.rental_agreements a),
      (select jsonb_agg(to_jsonb(l) order by l.agreement_id) from private.rental_agreement_application_links l),
      (select jsonb_agg(to_jsonb(c) order by c.id) from private.rental_agreement_signer_claims c),
      (select jsonb_agg(to_jsonb(s) order by s.agreement_id,s.user_id) from private.rental_agreement_signers s),
      (select jsonb_agg(to_jsonb(s) order by s.agreement_id,s.user_id) from private.rental_agreement_signatures s),
      (select jsonb_agg(to_jsonb(f) order by f.agreement_id) from private.rental_agreement_filings f)
    )::text,'UTF8')),'hex') as digest`);
  return snapshot;
}

export async function validateRentalAgreementWorkspaceBindingUpgrade(db, { assert, expectDatabaseError }) {
  await db.exec("reset role");
  const before = await retainedBindings(db);
  assert(before.legacy_links > 0 && before.slots > 1 && before.filings > 0,
    "The agreement binding upgrade needs legacy application links, named slots, and retained filings.");
  await db.exec(await readFile(new URL(`../supabase/migrations/${rentalAgreementWorkspaceBindingMigration}`, import.meta.url), "utf8"));
  await assertRentalAgreementWorkspaceBindingConstraints(db, { assert });

  // Assert the database constraints themselves using only privileged synthetic
  // rows in this disposable fixture. The application commands stay unchanged.
  await expectDatabaseError(() => db.query(`insert into private.rental_agreement_application_links(
    agreement_id,organization_id,application_id,setup_id,application_version
  ) select a.id,l.organization_id,l.application_id,l.setup_id,l.application_version
    from private.rental_agreement_application_links l join private.rental_agreements a on a.organization_id<>l.organization_id
    where not exists(select 1 from private.rental_agreement_application_links other where other.agreement_id=a.id)
    order by l.agreement_id,a.id limit 1`), "rental_agreement_application_links_workspace_fk");
  await expectDatabaseError(() => db.query(`update private.rental_agreement_signer_claims c set organization_id=(
    select o.id from public.organizations o where o.id<>c.organization_id order by o.id limit 1
  ) where c.id=(select id from private.rental_agreement_signer_claims order by id limit 1)`), "rental_agreement_signer_claims_workspace_fk");

  const after = await retainedBindings(db);
  assert(after.digest === before.digest, "The agreement workspace upgrade changed existing slots, signers, source pins, evidence or filings.");

  const fixtureNamespace = "workspace-binding-";
  const standalone = await validateRentalAgreements(db, { assert, expectDatabaseError, fixtureNamespace, migrationsApplied: true, standaloneOnly: true });
  const joint = await validateFirstTimeAgreementSigning(db, { assert, expectDatabaseError, fixtureNamespace,
    professional: true, jointFirstTime: true, assertNotifications: true });
  assert(standalone.filedIntoExactTenancy && standalone.executedEvidenceVerified && joint.exactIndependentInvitations
    && joint.persistentExecutedReceipt, "Valid standalone and joint agreement workflows must still file exact evidence.");

  return { validatedSameWorkspaceBindings: true, legacyBindingsPreserved: true, standaloneAndJointWorkflows: true };
}
