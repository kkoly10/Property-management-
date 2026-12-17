import { quote } from "./maintenance-postgres-fixture.mjs";

/**
 * @param {{ sql: (statement: string) => string, org: string, book: string }} workspace
 * @param {string} target The SQL-quoted property ID from a disposable fixture.
 * @param {number} count
 * @param {string} prefix
 * @param {string | null} [sharedHousehold]
 * @returns {{ personId: string, tenancyId: string }[]}
 */
export function seedOperatorResidentDirectoryTenancies({ sql, org, book }, target, count, prefix, sharedHousehold = null) {
  const reusedHousehold = sharedHousehold ? `${quote(sharedHousehold)}::uuid` : "gen_random_uuid()";
  return JSON.parse(sql(`with fixture as materialized (
      select n,gen_random_uuid() as person_id,${reusedHousehold} as household_id,
        gen_random_uuid() as unit_id,gen_random_uuid() as lease_id,gen_random_uuid() as account_id,gen_random_uuid() as tenancy_id,
        ${sharedHousehold ? "true" : "n%4=0"} as is_scheduled
      from generate_series(1,${count}) n
    ), people as (
      insert into public.people(id,organization_id,first_name,last_name,email)
      select person_id,${org},${quote(prefix)},'Resident',${quote(`${prefix.toLowerCase().replaceAll(" ", "-")}-`)}||n||'@example.invalid'
      from fixture where ${!sharedHousehold} returning id
    ), households as (
      insert into public.households(id,organization_id,display_name)
      select household_id,${org},${quote(prefix + " household ")}||n from fixture
      where ${!sharedHousehold} returning id
    ), members as (
      insert into public.household_members(organization_id,household_id,person_id,starts_on,is_primary_contact)
      select ${org},f.household_id,f.person_id,current_date-30,true from fixture f
      join people p on p.id=f.person_id join households h on h.id=f.household_id returning household_id
    ), units as (
      insert into public.units(id,organization_id,property_id,unit_code)
      select unit_id,${org},${target},${quote(prefix + "-")}||n from fixture returning id
    ), leases as (
      insert into public.leases(id,organization_id,property_id,unit_id,household_id,country_profile_id,
        start_date,end_date,rent_amount_minor,currency_code,status)
      select f.lease_id,${org},${target},u.id,f.household_id,p.country_profile_id,
        case when f.is_scheduled then current_date+2 else current_date-30 end,null,124500,'USD',
        (case when f.is_scheduled then 'recorded' else 'active' end)::public.lease_status
      from fixture f join units u on u.id=f.unit_id join public.properties p on p.id=${target}
      left join members m on m.household_id=f.household_id where ${Boolean(sharedHousehold)} or m.household_id is not null
      returning id,start_date
    ), accounts as (
      insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code)
      select account_id,${org},${book},${quote(prefix + "-")}||n,'USD' from fixture returning id
    ), tenancies as (
      insert into public.tenancies(id,organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,status)
      select f.tenancy_id,${org},${target},f.unit_id,f.household_id,l.id,a.id,l.start_date,
        (case when f.is_scheduled then 'scheduled' else 'active' end)::public.tenancy_status
      from fixture f join leases l on l.id=f.lease_id join accounts a on a.id=f.account_id returning id
    ) select jsonb_agg(jsonb_build_object('personId',f.person_id,'tenancyId',t.id) order by f.n)
      from fixture f join tenancies t on t.id=f.tenancy_id;`));
}
