import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";
import { reviewedMigrationPhase } from "./schema-migration-plan.mjs";

export const currentInventoryFormatVersion = 2;
const sections = ["relations", "functions", "policies", "constraints", "indexes", "triggers"];
const viewKinds = ["v", "m"];
const sha256Pattern = /^[a-f0-9]{64}$/;

// Catalog metadata only. Keep exact definition fingerprints without exporting function bodies or
// policy predicates. A fixed search path makes deparsed identities and definitions comparable.
export const inventoryQuery = `
with scoped_relations as (
  select r.oid, n.nspname || '.' || r.relname as identity, r.relkind, r.relrowsecurity, r.relforcerowsecurity,
    r.relowner,r.reloptions
  from pg_class r join pg_namespace n on n.oid=r.relnamespace
  where n.nspname in ('public','private','audit','reporting') and r.relkind in ('r','p','v','m','f')
    and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=r.oid and d.deptype='e')
), scoped_functions as (
  select p.oid, n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as identity,
    p.proacl,p.proowner,p.prosecdef
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','private','audit','reporting') and p.prokind in ('f','p','w')
    and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
), api_roles(role) as (values ('anon'),('authenticated'),('service_role'))
select jsonb_build_object(
  'formatVersion', ${currentInventoryFormatVersion},
  'relations', (select coalesce(jsonb_agg(jsonb_build_object(
    'identity',r.identity,'kind',r.relkind,'rowLevelSecurity',r.relrowsecurity,'forceRowLevelSecurity',r.relforcerowsecurity,
    'view',case when r.relkind in ('v','m') then jsonb_build_object(
      'owner',pg_get_userbyid(r.relowner),
      'definitionSha256',encode(sha256(convert_to(pg_get_viewdef(r.oid,false),'UTF8')),'hex'),
      'options',(select coalesce(jsonb_object_agg(option_name,option_value),'{}'::jsonb)
        from pg_options_to_table(r.reloptions))
    ) end,
    'columns',(select coalesce(jsonb_agg(jsonb_build_object(
      'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'nullable',not a.attnotnull
    ) order by a.attnum),'[]'::jsonb) from pg_attribute a where a.attrelid=r.oid and a.attnum>0 and not a.attisdropped),
    'grants',(select jsonb_object_agg(role,(select coalesce(jsonb_agg(privilege order by privilege collate "C"),'[]'::jsonb)
      from unnest(array['SELECT','INSERT','UPDATE','DELETE']) access(privilege)
      where has_table_privilege(role,r.oid,privilege))) from api_roles)
  ) order by r.identity collate "C"),'[]'::jsonb) from scoped_relations r),
  'functions', (select coalesce(jsonb_agg(jsonb_build_object(
    'identity',p.identity,'securityDefiner',p.prosecdef,'owner',pg_get_userbyid(p.proowner),
    'definitionSha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
    'execute',(select jsonb_object_agg(role,has_function_privilege(role,p.oid,'EXECUTE')) from api_roles)
      || jsonb_build_object('PUBLIC',exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        where acl.grantee=0 and acl.privilege_type='EXECUTE'))
  ) order by p.identity collate "C"),'[]'::jsonb) from scoped_functions p),
  'policies', (select coalesce(jsonb_agg(jsonb_build_object(
    'identity',schemaname || '.' || tablename || '.' || policyname,'command',cmd,'permissive',permissive='PERMISSIVE',
    'roles',(select jsonb_agg(role order by role::text collate "C") from unnest(roles) p(role)),
    'usingSha256',encode(sha256(convert_to(qual,'UTF8')),'hex'),
    'withCheckSha256',encode(sha256(convert_to(with_check,'UTF8')),'hex')
  ) order by schemaname collate "C",tablename collate "C",policyname collate "C"),'[]'::jsonb)
    from pg_policies where schemaname in ('public','private','audit','reporting')
      or (schemaname='storage' and tablename in ('buckets','objects'))),
  'constraints', (select coalesce(jsonb_agg(jsonb_build_object(
    'identity',r.identity || '.' || c.conname,'kind',c.contype,'validated',c.convalidated,
    'definitionSha256',encode(sha256(convert_to(pg_get_constraintdef(c.oid),'UTF8')),'hex')
  ) order by r.identity collate "C",c.conname collate "C"),'[]'::jsonb)
    from pg_constraint c join scoped_relations r on r.oid=c.conrelid),
  'indexes', (select coalesce(jsonb_agg(jsonb_build_object(
    'identity',r.identity || '.' || i.relname,'unique',x.indisunique,'valid',x.indisvalid,
    'definitionSha256',encode(sha256(convert_to(pg_get_indexdef(i.oid),'UTF8')),'hex')
  ) order by r.identity collate "C",i.relname collate "C"),'[]'::jsonb)
    from pg_index x join pg_class i on i.oid=x.indexrelid join scoped_relations r on r.oid=x.indrelid),
  'triggers', (select coalesce(jsonb_agg(jsonb_build_object(
    'identity',r.identity || '.' || t.tgname,'enabled',t.tgenabled,
    'definitionSha256',encode(sha256(convert_to(pg_get_triggerdef(t.oid),'UTF8')),'hex')
  ) order by r.identity collate "C",t.tgname collate "C"),'[]'::jsonb)
    from pg_trigger t join scoped_relations r on r.oid=t.tgrelid where not t.tgisinternal)
) as inventory`;

export const inventorySql = `
begin read only;
set local search_path = pg_catalog;
${inventoryQuery};
rollback;
`;

function isNamed(owner) {
  return typeof owner === "string" && owner.length > 0;
}

function hasCurrentMetadata(section, row) {
  if (section === "functions") return isNamed(row.owner);
  if (section !== "relations") return true;
  if (!viewKinds.includes(row.kind)) return ["r", "p", "f"].includes(row.kind) && row.view === null;
  const view = row.view;
  return isNamed(view?.owner) && typeof view.definitionSha256 === "string" && sha256Pattern.test(view.definitionSha256)
    && view.options !== null && typeof view.options === "object" && !Array.isArray(view.options)
    && Object.values(view.options).every((value) => typeof value === "string");
}

function indexManifest(inventory) {
  return Object.fromEntries(sections.map((section) => {
    const rows = inventory[section];
    if (!Array.isArray(rows) || rows.some((row) => typeof row?.identity !== "string" || !row.identity)) {
      throw new Error(`Invalid catalog inventory section: ${section}.`);
    }
    if (inventory.formatVersion === currentInventoryFormatVersion && rows.some((row) => !hasCurrentMetadata(section, row))) {
      throw new Error(`Missing or invalid catalog inventory v2 metadata: ${section}.`);
    }
    const entries = new Map(rows.map((row) => [row.identity, row]));
    if (entries.size !== rows.length) throw new Error(`Duplicate catalog identities in ${section}.`);
    return [section, entries];
  }));
}

export function compareInventories(expectedDocument, observedDocument) {
  const expectedInventory = expectedDocument?.inventory ?? expectedDocument;
  const observedInventory = observedDocument?.inventory ?? observedDocument;
  const supported = [1, currentInventoryFormatVersion];
  if (!supported.includes(expectedInventory?.formatVersion) || !supported.includes(observedInventory?.formatVersion)) {
    throw new Error("Unsupported catalog inventory format.");
  }
  if (expectedInventory.formatVersion !== observedInventory.formatVersion) {
    throw new Error("Catalog inventory formats differ. Capture both catalogs with the same inventory tool.");
  }
  const expected = indexManifest(expectedInventory);
  const observed = indexManifest(observedInventory);
  const differences = Object.fromEntries(sections.flatMap((section) => {
    const reference = expected[section];
    const actual = observed[section];
    const missing = [...reference.keys()].filter((id) => !actual.has(id)).sort();
    const unexpected = [...actual.keys()].filter((id) => !reference.has(id)).sort();
    const changed = [...reference.keys()].filter((id) => actual.has(id) && !isDeepStrictEqual(reference.get(id), actual.get(id))).sort();
    return missing.length || unexpected.length || changed.length ? [[section, { missing, unexpected, changed }]] : [];
  }));
  return { matches: Object.keys(differences).length === 0, differences };
}

async function main(args) {
  if (args.length === 0 || (args.length === 2 && args[0] === "--at")) {
    const phase = args.length ? reviewedMigrationPhase(JSON.parse(readFileSync(args[1], "utf8"))) : undefined;
    const report = await withLocalPostgres(({ psql, postgres }) => {
      const database = "crecy_catalog_inventory";
      psql("postgres", `create database ${database}`);
      const migrations = replayCurrentSchema(psql, database, { phase });
      const inventory = JSON.parse(psql(database, inventorySql, { script: true }));
      return { postgres, migrations, inventory };
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (args.length === 1 && args[0] === "--sql") {
    process.stdout.write(inventorySql);
    return;
  }
  if (args.length === 3 && args[0] === "--compare") {
    const [expected, observed] = args.slice(1).map((file) => JSON.parse(readFileSync(file, "utf8")));
    const result = compareInventories(expected, observed);
    console.log(JSON.stringify(result, null, 2));
    if (!result.matches) process.exitCode = 1;
    return;
  }
  throw new Error("Use: node scripts/schema-inventory.mjs [--sql | --at <review-plan.json> | --compare <expected.json> <observed.json>]");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
