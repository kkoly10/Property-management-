import { randomUUID } from "node:crypto";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";

export function seedOperatorRentalAgreementQueue(run, confirmed = {}, { sourceSha256 = "a".repeat(64), sourceSizeBytes = 128 } = {}) {
  const nonce = randomUUID();
  const idFor = (n) => nonce.slice(0, 24) + n.toString(16).padStart(12, "0");
  const series = (start, end) => Array.from({ length: end - start + 1 }, (_, index) => idFor(start + index));
  const owner = confirmed.owner ?? randomUUID();
  const renter = confirmed.renter ?? randomUUID();
  const [manager, unverified, otherOwner, bookkeeper] = Array.from({ length: 4 }, () => randomUUID());
  const identities = { owner, renter, manager, unverified, otherOwner, bookkeeper };
  const seeded = Object.entries(identities).filter(([role]) => !confirmed[role]).map(([role, id]) =>
    `(${quote(id)},${quote(`agreement-queue-${role}-${nonce.slice(0, 12)}@example.invalid`)},${role === "unverified" ? "null" : "now()"})`);
  run(`insert into auth.users(id,email,email_confirmed_at) values ${seeded.join(",")};`);

  function workspace(actor) {
    const [org, entity, book] = Array.from({ length: 3 }, () => randomUUID());
    run(`insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
        values(${quote(org)},'Agreement queue fixture',${quote(org)},'US','en-US','UTC','property_manager',${quote(actor)});
      insert into public.organization_memberships(organization_id,user_id,role_code,status)
        values(${quote(org)},${quote(actor)},'org_owner','active');
      insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status)
        values(${quote(org)},'growth','US','active');
      insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,created_by)
        values(${quote(entity)},${quote(org)},'Fixture LLC','Fixture LLC','US','company',${quote(actor)});
      insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
        values(${quote(book)},${quote(org)},${quote(entity)},'Fixture book','USD');`);
    return { org, entity, book, actor };
  }

  function rental({ org, entity, book, actor }, name) {
    const [property, unit, document, version] = Array.from({ length: 4 }, () => randomUUID());
    run(`insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,country_code,
      address_line1,time_zone,status) values(${quote(property)},${quote(org)},${quote(entity)},${quote(book)},
        (select id from public.country_profiles where code='US_NATIONAL'),${quote(name)},'multifamily','US','1 Fixture Lane','UTC','active');
      insert into public.units(id,organization_id,property_id,unit_code) values(${quote(unit)},${quote(org)},${quote(property)},'A');
      insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
        values(${quote(document)},${quote(org)},${quote(property)},${quote(unit)},'rental_agreement_source','Synthetic PDF',${quote(actor)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
        sha256_hex,original_filename,upload_status) values(${quote(version)},${quote(org)},${quote(document)},1,
        'private-documents',${quote(`organizations/${org}/unit/${unit}/${version}/fixture.pdf`)},'application/pdf',
        ${quote(sourceSizeBytes)},${quote(sourceSha256)},'fixture.pdf','clean');`);
    return { org, property, unit, actor, version, name };
  }

  function agreements(scope, start, end, age, history = false) {
    const ids = series(start, end);
    const status = history ? "case i % 4 when 1 then 'open' when 2 then 'declined' when 3 then 'void' else 'executed' end" : "'open'";
    run(`with samples as (
        select id,i::integer,${status} as status,statement_timestamp()-make_interval(days=>${age})
          -(floor((i-1)/37.0)*interval '1 microsecond') as issued_at
        from unnest(array[${ids.map(quote).join(",")}]::uuid[]) with ordinality rows(id,i)
      ) insert into private.rental_agreements(id,organization_id,property_id,unit_id,source_version_id,source_sha256,title,property_label,unit_label,
        created_by,issue_hash,issued_at,expires_at,status,closed_at,evidence,evidence_sha256)
      select id,${quote(scope.org)},${quote(scope.property)},${quote(scope.unit)},${quote(scope.version)},${quote(sourceSha256)},
        ${quote(scope.name)}||' signing request '||i,${quote(scope.name)},'A',${quote(scope.actor)},repeat('b',64),issued_at,
        statement_timestamp()+make_interval(days=>${history ? -1 : 14}),status,case when status<>'open' then statement_timestamp() end,
        case when status='executed' then '{"fixture":true}'::jsonb end,
        case when status='executed' then repeat('c',64) end from samples;
      insert into private.rental_agreement_signers(agreement_id,user_id,capacity)
      select id,${quote(scope.actor)},'landlord' from unnest(array[${ids.map(quote).join(",")}]::uuid[]) items(id);`);
    return ids;
  }

  const primary = workspace(owner);
  const home = rental(primary, "Visible property");
  const sibling = rental(primary, "Different property");
  const other = rental(workspace(otherOwner), "Outside workspace");
  const membership = randomUUID();
  run(`insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
    values(${quote(membership)},${quote(primary.org)},${quote(manager)},'property_manager','active'),
      (${quote(randomUUID())},${quote(primary.org)},${quote(unverified)},'org_owner','active'),
      (${quote(randomUUID())},${quote(primary.org)},${quote(bookkeeper)},'accountant','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values(${quote(primary.org)},${quote(membership)},${quote(home.property)});`);

  const open = agreements(home, 1, 123, 40);
  const history = agreements(home, 201, 320, 10, true);
  const [siblingAgreement] = agreements(sibling, 901, 901, 2);
  const [otherAgreement] = agreements(other, 902, 902, 1);
  const oldest = open.at(-1);
  run(`insert into private.rental_agreement_signers(agreement_id,user_id,capacity) values(${quote(oldest)},${quote(renter)},'lessee');`);
  return { ...identities, primary, home, open, history, siblingAgreement, otherAgreement, oldest };
}

export function seedParticipantRentalAgreementHistory(run, fixture, sourceSha256 = "a".repeat(64)) {
  const named = [fixture.otherAgreement, ...fixture.history];
  run(`insert into private.rental_agreement_signers(agreement_id,user_id,capacity)
    select id,${quote(fixture.renter)},'lessee' from unnest(array[${named.map(quote).join(",")}]::uuid[]) items(id);`);

  const sign = (actor, name) => JSON.parse(run(`set role service_role; select public.sign_rental_agreement(
    ${quote(actor)},${quote(fixture.oldest)},${quote(fixture.home.version)},${quote(sourceSha256)},${quote(name)},
    'esign_consent@1.0.0#260463bcf84a7827',true,true);`));
  if (sign(fixture.owner, "Fixture Landlord").status !== "open" || sign(fixture.renter, "Fixture Renter").status !== "executed") {
    throw new Error("The exact local fixture agreement did not complete after both verified signatures.");
  }
  return [...named, fixture.oldest];
}
