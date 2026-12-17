import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function validateInspectionTemplates(db) {
  const [org, home, owner, outsider, leasing, entity, book, property, separateProperty, homeEntity, homeBook, homeProperty] =
    Array.from({ length: 12 }, randomUUID);
  const result = async (sql, params) => (await db.query(sql, params)).rows[0].result;
  const act = (who = owner) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${who}'; set request.jwt.claim.aal='aal2'`);
  await db.exec("reset role; reset request.jwt.claims; reset crecy.active_organization_id");
  await db.query("insert into auth.users(id,email) values ($1,'template-owner@example.invalid'),($2,'template-outsider@example.invalid'),($3,'template-leasing@example.invalid')",
    [owner, outsider, leasing]);
  for (const [organization, path, operatingEntity, accountingBook] of [
    [org, "property_manager", entity, book], [home, "self_managing", homeEntity, homeBook],
  ]) {
    await db.query("insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by) "
      + "values($1,'Checklist templates fixture',$2,'US','en-US','UTC',$3,$4)", [organization, "inspection-template-" + organization, path, owner]);
    await db.query("insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,trial_ends_at) "
      + "values($1,$2,'US',now()+interval '1 day')", [organization, path === "property_manager" ? "growth" : "free"]);
    await db.query("insert into public.organization_memberships(organization_id,user_id,role_code,status) values($1,$2,'org_owner','active')",
      [organization, owner]);
    await db.query("insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,created_by) "
      + "values($1,$2,'Synthetic entity','Synthetic entity','US','company',$3)", [operatingEntity, organization, owner]);
    await db.query("insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code) "
      + "values($1,$2,$3,'Synthetic book','USD')", [accountingBook, organization, operatingEntity]);
  }
  for (const [id, organization, operatingEntity, accountingBook] of [
    [property, org, entity, book], [separateProperty, org, entity, book], [homeProperty, home, homeEntity, homeBook],
  ]) {
    await db.query("insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,country_code,address_line1,time_zone) "
      + "values($1,$2,$3,$4,(select id from public.country_profiles where code='US_NATIONAL' limit 1),'Fixture property','single_family','US','Fixture address','UTC')",
    [id, organization, operatingEntity, accountingBook]);
  }
  const membership = await result("insert into public.organization_memberships(organization_id,user_id,role_code,status) "
    + "values($1,$2,'property_manager','active') returning id as result", [org, leasing]);
  await db.query("insert into public.membership_property_scopes(organization_id,membership_id,property_id) values($1,$2,$3)",
    [org, membership, property]);

  async function episode(organization, propertyId, accountingBook, code) {
    const [tenancy, unit, household, lease, account] = Array.from({ length: 5 }, randomUUID);
    await db.query("insert into public.units(id,organization_id,property_id,unit_code) values($1,$2,$3,$4)", [unit, organization, propertyId, code]);
    await db.query("insert into public.households(id,organization_id,display_name) values($1,$2,'Fixture household')", [household, organization]);
    await db.query("insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code) "
      + "values($1,$2,$3,$4,'USD')", [account, organization, accountingBook, "template-fixture-" + code]);
    await db.query("insert into public.leases(id,organization_id,property_id,unit_id,household_id,country_profile_id,start_date,end_date,rent_amount_minor,currency_code) "
      + "values($1,$2,$3,$4,$5,(select country_profile_id from public.properties where id=$3),current_date-10,current_date+10,100,'USD')",
    [lease, organization, propertyId, unit, household]);
    await db.query("insert into public.tenancies(id,organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,possession_end,status) "
      + "values($1,$2,$3,$4,$5,$6,$7,current_date-10,current_date+10,'active')", [tenancy, organization, propertyId, unit, household, lease, account]);
    return tenancy;
  }
  const first = await episode(org, property, book, "source");
  const next = await episode(org, property, book, "next");
  const separate = await episode(org, separateProperty, book, "separate");
  const selfManaged = await episode(home, homeProperty, homeBook, "home");
  const source = randomUUID();
  const inspection = randomUUID();
  const saveOp = randomUUID();
  const applyOp = randomUUID();
  const observations = [
    { label: "Entry door", condition: "worn", notes: "Original private observation" },
    { label: "Window latch", condition: "needs_attention", notes: "Original private finding" },
  ];
  const updated = [{ label: "Different label", condition: "good", notes: "Another private note" }];
  const write = (version, tenancy = first, id = source, checklist = observations) => result(
    "select public.save_tenancy_condition_inspection($1,$2,$3,$4,$5,'move_out',current_date,$6::jsonb,'Operator private notes',false) as result",
    [org, tenancy, id, version, randomUUID(), JSON.stringify(checklist)],
  );
  const list = (tenancy = next, organization = org) =>
    result("select public.list_condition_checklist_templates($1,$2) as result", [organization, tenancy]);
  const save = (version = 1, operation = saveOp, name = "Standard walk-through", tenancy = first) =>
    result("select public.save_condition_checklist_template($1,$2,$3,$4,$5,$6) as result", [org, tenancy, source, version, operation, name]);
  const apply = (id, operation = applyOp, target = inspection, tenancy = next, dayOffset = 0) => result(
    "select public.apply_condition_checklist_template($1,$2,$3,$4,$5,'periodic',current_date+$6::integer) as result",
    [org, tenancy, id, target, operation, dayOffset],
  );
  const archive = (id, tenancy = next) =>
    result("select public.archive_condition_checklist_template($1,$2,$3) as result", [org, tenancy, id]);
  const detail = () => result("select public.get_tenancy_condition_inspection($1,$2,$3) as result", [org, next, inspection]);

  await act(outsider);
  await assert.rejects(() => list(), /ORGANIZATION_SCOPE_DENIED/);
  await act();
  await assert.rejects(() => list(selfManaged, home), /INSPECTION_TEMPLATE_SCOPE_DENIED/);
  await assert.rejects(() => list(selfManaged), /INSPECTION_TEMPLATE_SCOPE_DENIED/);
  await act(leasing);
  await assert.rejects(() => list(separate), /INSPECTION_TEMPLATE_SCOPE_DENIED/);
  await assert.rejects(() => db.query("select * from private.condition_checklist_templates"), /permission denied/);
  assert.deepEqual(await list(), []);
  await write(0);
  await assert.rejects(() => save(2, randomUUID()), /INSPECTION_VERSION_CONFLICT/);
  await assert.rejects(() => save(1, randomUUID(), "Wrong tenancy", next), /INSPECTION_NOT_FOUND/);
  const saved = await save();
  assert.deepEqual(await save(), saved);
  await assert.rejects(() => save(1, saveOp, "Different"), /INSPECTION_TEMPLATE_OPERATION_CONFLICT/);
  await assert.rejects(() => save(1, randomUUID(), "  STANDARD WALK-THROUGH "), /INSPECTION_TEMPLATE_NAME_USED/);
  await write(1, first, source, updated);
  assert.deepEqual(await save(), saved, "Exact save replay must retain the pinned source version");
  await assert.rejects(() => save(1, randomUUID(), "Stale checklist"), /INSPECTION_VERSION_CONFLICT/);
  assert.deepEqual(await list(), [{ id: saved.id, name: saved.name, itemCount: 2 }]);
  await assert.rejects(() => apply(saved.id, randomUUID(), randomUUID(), next, 3), /INSPECTION_INPUT_INVALID/);

  await act();
  assert.deepEqual(await list(separate), []);
  await assert.rejects(() => apply(saved.id, randomUUID(), randomUUID(), separate), /INSPECTION_TEMPLATE_NOT_FOUND/);
  await assert.rejects(() => archive(saved.id, separate), /INSPECTION_TEMPLATE_NOT_FOUND/);
  await act(leasing);
  const draft = await apply(saved.id);
  assert.deepEqual(draft, { id: inspection, version: 1, finalizedAt: null });
  assert.deepEqual(await apply(saved.id), draft);
  await assert.rejects(() => apply(saved.id, applyOp, randomUUID()), /INSPECTION_TEMPLATE_OPERATION_CONFLICT/);
  await assert.rejects(() => apply(saved.id, randomUUID(), inspection), /INSPECTION_VERSION_CONFLICT/);
  const pasted = await detail();
  assert.equal(pasted.purpose, "periodic");
  assert.equal(pasted.notes, "");
  assert.deepEqual(pasted.checklist, observations.map(({ label }) => ({ label, condition: "not_assessed", notes: "" })));

  const archived = await archive(saved.id);
  assert.deepEqual(await archive(saved.id), archived);
  assert.deepEqual(await list(), []);
  await assert.rejects(() => apply(saved.id, randomUUID(), randomUUID()), /INSPECTION_TEMPLATE_NOT_FOUND/);
  assert.deepEqual(await apply(saved.id), draft, "The original draft receipt must survive template archival");
  assert.deepEqual(await detail(), pasted, "Archiving a template must leave earlier drafts unchanged");
  assert.equal((await write(1, next, inspection, updated)).version, 2);
  assert.deepEqual((await detail()).checklist, updated);
  const replacement = await save(2, randomUUID());
  assert.notEqual(replacement.id, saved.id);
  assert.deepEqual(await list(), [{ id: replacement.id, name: replacement.name, itemCount: 1 }]);
  for (let index = 1; index <= 24; index++) await save(2, randomUUID(), `Checklist ${index}`);
  assert.equal((await list()).length, 25);
  await assert.rejects(() => save(2, randomUUID(), "Over limit"), /INSPECTION_TEMPLATE_LIMIT/);

  await db.exec("reset role");
  await db.query("update public.organizations set status='closing' where id=$1", [org]);
  await act(leasing);
  await assert.rejects(() => apply(replacement.id, randomUUID(), randomUUID()), /INSPECTION_TEMPLATE_WORKSPACE_CLOSED/);
  assert.deepEqual(await apply(saved.id), draft);
  await db.exec("reset role");
  await db.query("update public.organization_memberships set status='suspended' where id=$1", [membership]);
  await act(leasing);
  await assert.rejects(() => apply(saved.id), /ORGANIZATION_SCOPE_DENIED/);

  await db.exec("reset role; set role service_role");
  await assert.rejects(() => list(), /permission denied/);
  await db.exec("reset role; set role anon");
  await assert.rejects(() => list(), /permission denied/);
  await db.exec("reset role");
  const effects = await result(`select jsonb_build_object(
    'applied', (select count(*) from audit.audit_events where organization_id=$1 and action_code='tenancy.condition_checklist_template_applied'),
    'archived', (select count(*) from audit.audit_events where organization_id=$1 and action_code='tenancy.condition_checklist_template_archived'),
    'outbox', (select count(*) from private.outbox_events where organization_id=$1),
    'deliveries', (select count(*) from private.condition_inspection_deliveries d join private.tenancy_condition_inspections i on i.id=d.inspection_id where i.organization_id=$1),
    'evidence', (select count(*) from private.condition_inspection_evidence e join private.tenancy_condition_inspections i on i.id=e.inspection_id where i.organization_id=$1),
    'repairs', (select count(*) from private.condition_inspection_repairs r join private.tenancy_condition_inspections i on i.id=r.inspection_id where i.organization_id=$1),
    'notices', (select count(*) from private.inspection_deposit_notices n join private.condition_inspection_deliveries d on d.id=n.delivery_id
      join private.tenancy_condition_inspections i on i.id=d.inspection_id where i.organization_id=$1),
    'depositEntries', (select count(*) from private.tenancy_deposit_entries where organization_id=$1),
    'handover', (select count(*) from private.tenancy_move_in where organization_id=$1),
    'charges', (select count(*) from public.charge_schedules where organization_id=$1)) as result`, [org]);
  assert.deepEqual(effects, { applied: 1, archived: 1, outbox: 0, deliveries: 0, evidence: 0, repairs: 0, notices: 0,
    depositEntries: 0, handover: 0, charges: 0 });
  await db.exec("reset request.jwt.claim.sub; reset request.jwt.claim.aal; reset crecy.active_organization_id");
}
