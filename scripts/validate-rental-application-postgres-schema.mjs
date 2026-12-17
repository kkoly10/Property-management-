import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

await withLocalPostgres(({ psql, postgres }) => {
  const database = "crecy_schema_qualification";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { publicTables, activationGuard, episodeGuard, possessionGuard, oldPossessionIndex, grantMismatches } = JSON.parse(psql(database, `
    with expected_grants (role, signature, allowed) as (values
      ('authenticated', 'public.sign_document(uuid,uuid,text,boolean,text,boolean,text,text,text,text)', false),
      ('service_role', 'public.sign_reviewed_document(uuid,uuid,uuid,uuid,text,text,text,text)', true),
      ('authenticated', 'public.get_operator_payment_export(date,date,uuid,uuid)', false),
      ('authenticated', 'public.get_operator_payment_export_for_organization(uuid,date,date,uuid,uuid)', true),
      ('service_role', 'public.complete_notification_job(uuid,text,text)', false),
      ('service_role', 'public.fail_notification_job(uuid,text,boolean)', false),
      ('service_role', 'public.complete_document_scan(uuid,text,text,text,text)', false),
      ('service_role', 'public.fail_document_scan(uuid,text,boolean)', false),
      ('service_role', 'public.complete_notification_attempt(uuid,text,text,text)', true),
      ('service_role', 'public.fail_notification_attempt(uuid,text,text,boolean)', true),
      ('service_role', 'public.complete_document_scan_attempt(uuid,text,text,text,text,text)', true),
      ('service_role', 'public.fail_document_scan_attempt(uuid,text,text,boolean)', true),
      ('authenticated', 'public.activate_homeowner_lease_setup(uuid,uuid,integer,boolean,boolean)', false),
      ('authenticated', 'public.activate_homeowner_lease_episode(uuid,uuid,uuid,integer,boolean,boolean)', true),
      ('authenticated', 'public.issue_rental_application_agreement(uuid,uuid,uuid,integer,uuid,uuid,integer,boolean)', false),
      ('authenticated', 'public.send_rental_application_agreement(uuid,uuid,uuid,integer,integer,uuid,uuid,integer,boolean,boolean)', true)
    )
    select jsonb_build_object(
      'publicTables', (select count(*) from pg_tables where schemaname='public'),
      'activationGuard', exists (select 1 from pg_trigger
        where tgrelid='public.tenancies'::regclass
          and tgname='rental_application_tenancy_activation_guard' and tgdeferrable and tginitdeferred),
      'episodeGuard', exists (select 1 from pg_constraint
        where conrelid='public.tenancies'::regclass
          and conname='tenancies_unit_reservation_dates_excl' and contype='x' and convalidated),
      'possessionGuard', exists (select 1 from pg_index
        where indrelid='public.tenancies'::regclass and indisvalid and indisunique
          and indexrelid=to_regclass('public.tenancies_unit_one_physical_possession')),
      'oldPossessionIndex', to_regclass('public.tenancies_unit_active_unique') is not null,
      'grantMismatches', (select coalesce(jsonb_agg(to_jsonb(g) order by role, signature), '[]')
        from expected_grants g where
          (has_function_privilege(role, to_regprocedure(signature), 'EXECUTE') is true) is distinct from allowed)
    )
  `));
  if (!publicTables || !activationGuard || !episodeGuard || !possessionGuard || oldPossessionIndex) {
    throw new Error("Current PostgreSQL schema is missing required tenancy guards.");
  }
  if (grantMismatches.length) {
    throw new Error(`Unexpected effective PostgreSQL RPC grants: ${JSON.stringify(grantMismatches)}`);
  }
  console.log(JSON.stringify({ postgres, migrations, publicTables, activationGuard, episodeGuard,
    possessionGuard, oldPossessionIndex, contractedGrantsPassed: true }));
});
