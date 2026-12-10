import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const key = () => quote(randomUUID());
const caseId = (number) => `81000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const orderedIds = (first, last) => Array.from({ length: first - last + 1 }, (_, index) => caseId(first - index));

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_workspace_privacy_queue";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (sql) => psql(database, sql, { script: true });
  const [organization, otherOrganization, owner, staff, requester, outsider] = Array.from({ length: 6 }, key);
  run(`insert into auth.users(id,email) values
    (${owner},'owner@example.invalid'),(${staff},'staff@example.invalid'),
    (${requester},'requester@example.invalid'),(${outsider},'outsider@example.invalid');
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
    values (${organization},'Synthetic privacy queue',${organization},'US','en-US','UTC','property_manager',${owner}),
      (${otherOrganization},'Synthetic other workspace',${otherOrganization},'US','en-US','UTC','property_manager',${owner});
    insert into public.organization_memberships(organization_id,user_id,role_code,status) values
      (${organization},${owner},'org_owner','active'),(${organization},${staff},'property_manager','active'),
      (${otherOrganization},${owner},'org_owner','active');
    insert into public.privacy_requests(id,organization_id,requester_user_id,request_type,controller_role,status,created_at,due_at,completed_at)
    select ('81000000-0000-4000-8000-'||lpad(g.number::text,12,'0'))::uuid,${organization}::uuid,
      case g.number when 1 then ${staff}::uuid when 2 then ${owner}::uuid else ${requester}::uuid end,
      'deletion','operator',case when g.number<=36 then 'operator_action_required' else 'denied' end,
      case when g.number<=36 then '2026-01-01 UTC'::timestamptz else '2026-02-01 UTC'::timestamptz end,
      '2026-03-01 UTC',case when g.number>36 then '2026-02-21 UTC'::timestamptz end
    from generate_series(1,160) g(number);
    insert into public.privacy_requests(id,organization_id,requester_user_id,request_type,controller_role,due_at)
      values (${quote(caseId(200))},${otherOrganization},${owner},'access','operator',now());
    insert into private.privacy_request_jobs(privacy_request_id,job_type,status)
    select ('81000000-0000-4000-8000-'||lpad(g.number::text,12,'0'))::uuid,'delete','blocked_by_hold'
    from generate_series(1,67) g(number) where g.number<=4 or g.number>=37;
    insert into private.privacy_request_jobs(privacy_request_id,job_type,status)
      values (${quote(caseId(4))},'discover','blocked_by_hold');`);

  const rpc = (actor, call, settings = "") => JSON.parse(run(`set role authenticated;
    set request.jwt.claim.sub=${actor}; set request.jwt.claim.aal='aal2'; ${settings}
    select public.${call};`));
  const page = (actor, queue, cursor = null) => rpc(actor, `get_workspace_privacy_case_page(${organization},
    ${quote(queue)},${cursor ? quote(cursor) : "null"})`);
  const ids = (result) => result.items.map((item) => item.privacyRequestId);
  const expectedSummary = { all: 160, open: 36, holds: 35 };

  const recent = rpc(owner, `get_privacy_request_workspace(${organization})`);
  assert.equal(recent.items.length, 100);
  assert.ok(recent.items.every((item) => item.status === "denied"));
  const first = page(owner, "open");
  assert.deepEqual(first.summary, expectedSummary);
  assert.deepEqual(ids(first), orderedIds(36, 7));
  assert.equal(first.nextCursor, caseId(7));
  const second = page(owner, "open", first.nextCursor);
  assert.deepEqual(ids(second), orderedIds(6, 1));
  assert.equal(second.nextCursor, null);
  assert.equal(second.items.find((row) => row.privacyRequestId === caseId(2)).canCancel, true);
  assert.equal(second.items.find((row) => row.privacyRequestId === caseId(1)).canCancel, false);

  const held = page(owner, "holds");
  assert.deepEqual(held.summary, expectedSummary);
  assert.deepEqual(ids(held), orderedIds(67, 38));
  assert.ok(held.items.every((item) => item.blockedByHold && item.status === "denied"));
  assert.deepEqual(ids(page(owner, "holds", held.nextCursor)), [caseId(37), ...orderedIds(4, 1)]);
  assert.deepEqual(ids(page(owner, "all", caseId(200))), []);

  const limited = page(staff, "all");
  assert.equal(limited.canRecordOutcomes, false);
  assert.deepEqual(limited.summary, { all: 1, open: 1, holds: 1 });
  assert.deepEqual(ids(limited), [caseId(1)]);
  assert.deepEqual(ids(page(staff, "all", caseId(2))), []);
  assert.throws(() => page(outsider, "all"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => page(owner, "invalid"), /PRIVACY_REQUEST_VIEW_INVALID/);
  assert.throws(() => rpc(owner, `get_workspace_privacy_case_page(${otherOrganization},'all')`,
    `set crecy.active_organization_id=${organization};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(run(`select has_function_privilege('authenticated','public.get_workspace_privacy_case_page(uuid,text,uuid)','execute')
    and not has_function_privilege('anon','public.get_workspace_privacy_case_page(uuid,text,uuid)','execute')
    and not has_function_privilege('service_role','public.get_workspace_privacy_case_page(uuid,text,uuid)','execute');`), "t");

  run(`update public.organizations set status='closed' where id=${organization};`);
  const retained = page(owner, "holds");
  assert.deepEqual(retained.organizations, []);
  assert.deepEqual(retained.summary, expectedSummary);
  const readiness = rpc(owner, `get_organization_closure_readiness(${organization})`).counts;
  assert.equal(readiness.openPrivacyRequests, retained.summary.open);
  assert.equal(readiness.privacyCasesWithHolds, retained.summary.holds);
  assert.equal(rpc(staff, "get_relationship_privacy_request_workspace(null::uuid)").items[0].privacyRequestId, caseId(1));
  console.log(JSON.stringify({ postgres, migrations, counts: expectedSummary, oldOpenCasesVisible: true,
    tiedCursor: true, terminalHoldsRetained: true, authorityBound: true, personalHistoryPreserved: true }));
});
