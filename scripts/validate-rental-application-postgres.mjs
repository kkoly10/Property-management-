import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

// Focused transaction test for the deferred B4 tenancy guard.
await withLocalPostgres(({ psql }) => {
  const database = "crecy_b4_guard";
  psql("postgres", `create database ${database}`);
  const blocked = (statement, label) => {
    try {
      psql(database, statement);
    } catch (error) {
      if (error.message.includes("APPLICATION_LEASE_PREPARATION_ACTIVE")) return;
      throw new Error(`${label}: expected deferred tenancy guard failure. ${error.message}`, { cause: error });
    }
    throw new Error(`${label}: expected deferred tenancy guard failure.`);
  };
  const source = readFileSync(resolve(import.meta.dirname,
    "../supabase/migrations/20261008020000_verified_rental_applications.sql"), "utf8");
  const start = source.indexOf("create or replace function private.prevent_rental_application_tenancy_bypass()");
  const finish = source.indexOf("end; $$;", start) + "end; $$;".length;
  const triggerStart = source.indexOf("create constraint trigger rental_application_tenancy_activation_guard", finish);
  const triggerFinish = source.indexOf(";", triggerStart) + 1;
  if (start < 0 || triggerStart < 0 || finish < start || triggerFinish <= triggerStart) {
    throw new Error("Cannot extract the unchanged B4 deferred guard and trigger.");
  }
  // The fixture deliberately contains only the guard's referenced columns.
  // Full migration installation/grants are independently covered by pnpm test:db.
  psql(database, `create schema private;
    create table public.rental_applications(organization_id uuid,unit_id uuid,status text);
    create table public.tenancies(id uuid primary key,organization_id uuid,unit_id uuid,status text);`);
  psql(database, source.slice(start, finish) + "\n" + source.slice(triggerStart, triggerFinish));
  const org = "'10101010-1010-4010-8010-101010101010'";
  const unit = "'20202020-2020-4020-8020-202020202020'";
  const existing = "'30303030-3030-4030-8030-303030303030'";
  const scheduled = "'40404040-4040-4040-8040-404040404040'";
  const rejected = "'50505050-5050-4050-8050-505050505050'";
  // Commit the existing tenancies BEFORE selecting an applicant. A multi-statement
  // psql -c request is one implicit transaction and would correctly trip the deferred guard.
  psql(database, `insert into public.tenancies values(${existing},${org},${unit},'active');
    insert into public.tenancies values(${scheduled},${org},${unit},'scheduled');`);
  psql(database, `insert into public.rental_applications values(${org},${unit},'lease_preparation')`);
  blocked(`begin;insert into public.tenancies values(${rejected},${org},${unit},'active');commit;`,
    "Direct active tenancy insertion");
  blocked(`begin;update public.tenancies set status='active' where id=${scheduled};commit;`,
    "Scheduled-to-active occupancy bypass");
  blocked(`begin;update public.tenancies set status='notice_given' where id=${scheduled};commit;`,
    "Scheduled-to-notice occupancy bypass");
  psql(database, `update public.tenancies set status='notice_given' where id=${existing}`);
  if (psql(database, `select status from public.tenancies where id=${existing}`) !== "notice_given") {
    throw new Error("A valid existing occupant could not enter notice.");
  }
  psql(database, `update public.rental_applications set status='converted'`);
  psql(database, `update public.tenancies set status='active' where id=${scheduled}`);
  if (psql(database, `select status from public.tenancies where id=${scheduled}`) !== "active") {
    throw new Error("Correctly converted application could not release the tenancy guard.");
  }
  console.log(JSON.stringify({
    postgresqlDeferredGuard: true, directInsertionDenied: true, scheduledActivationDenied: true,
    scheduledNoticeDenied: true, validExistingNoticeAllowed: true, convertedApplicationReleasedGuard: true,
    fullPostgresqlApplicationLifecycle: false, concurrencyCertified: false,
  }));
});
