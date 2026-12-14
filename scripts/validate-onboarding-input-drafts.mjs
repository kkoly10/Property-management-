import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function validateOnboardingInputDrafts(db) {
  const [actor, outsider, unverified, orgOperation, rentalOperation, propertyOperation] = Array.from({ length: 6 }, randomUUID);
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const setFixtureActor = async (id) => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
  };
  const expectError = async (sql, params, pattern) => {
    await db.exec("savepoint setup_rejection");
    try {
      await assert.rejects(result(sql, params), pattern);
    } finally {
      await db.exec("rollback to savepoint setup_rejection; release savepoint setup_rejection");
    }
  };
  const orgDraft = "select public.get_organization_setup_draft('property_manager',null) as result";
  const saveOrg = "select public.save_organization_setup_draft('property_manager',null,$1,$2,$3::jsonb) as result";
  const completeOrg = "select public.complete_organization_setup_draft($1,'property_manager',null,$2,$3,$4,$5,'property_manager','CA','en-CA','America/Toronto',$6) as result";
  const createLandlord = "select public.create_organization_as_actor($1,'Draft landlord',$2,'self_managing','CA','en-CA','America/Toronto','fixture-consent-version',$3) as result";
  const readInventory = "select public.get_inventory_setup_draft($1,$2) as result";
  const saveInventory = "select public.save_inventory_setup_draft($1,$2,$3,$4,$5::jsonb) as result";
  const completeInventory = "select public.complete_inventory_setup($1,$2,$3,$4,$5::jsonb,$6) as result";
  const body = JSON.stringify;

  await db.exec("reset role; begin");
  try {
    await db.query("insert into auth.users(id,email_confirmed_at) values($1,now()),($2,now()),($3,null)", [actor, outsider, unverified]);
    await setFixtureActor(unverified);
    await expectError(orgDraft, [], /ORGANIZATION_SETUP_UNAVAILABLE/);

    await setFixtureActor(actor);
    const proposed = { displayName: "Synthetic managed portfolio", headquartersCountryCode: "CA", defaultTimeZone: "America/Toronto" };
    assert.deepEqual(await result(saveOrg, [0, orgOperation, body(proposed)]), { revision: 1 });
    await expectError(saveOrg, [0, randomUUID(), "{}"], /ORGANIZATION_SETUP_CHANGED/);
    await expectError(saveOrg, [1, orgOperation, '{"acceptedTerms":"on"}'], /INVALID_ORGANIZATION_SETUP_DRAFT/);
    assert.deepEqual(await result(orgDraft), { revision: 1, fields: proposed, operationKey: orgOperation });
    await setFixtureActor(outsider);
    assert.deepEqual(await result(orgDraft), { revision: 0, fields: {}, operationKey: null });

    await db.exec("reset role; set role service_role");
    const orgArgs = [actor, 1, orgOperation, proposed.displayName, `draft-pro-${actor}`, "fixture-consent-version"];
    await expectError(completeOrg, [actor, 0, ...orgArgs.slice(2)], /ORGANIZATION_SETUP_CHANGED/);
    const professional = await result(completeOrg, orgArgs);
    assert.deepEqual(await result(completeOrg, orgArgs), professional);
    await expectError(completeOrg, [...orgArgs.slice(0, 5), "another-consent-version"], /IDEMPOTENCY_CONFLICT/);
    const landlord = await result(createLandlord, [actor, `draft-home-${actor}`, randomUUID()]);

    await setFixtureActor(actor);
    const book = await result("select public.create_operating_entity_and_book($1,'Draft Corp','Draft','CA','company','CAD','Canadian book',$2) as result", [professional.organizationId, randomUUID()]);
    const propertyFields = { accountingBookId: book.accountingBookId, name: "Partial property address", timeZone: "America/Toronto" };
    const propertyArgs = [professional.organizationId, "property", 0, propertyOperation, body(propertyFields)];
    assert.deepEqual(await result(saveInventory, propertyArgs), { revision: 1 });
    assert.deepEqual(await result(readInventory, propertyArgs.slice(0, 2)), { revision: 1, fields: propertyFields, operationKey: propertyOperation });
    await expectError(saveInventory, [landlord.organizationId, "property", 0, randomUUID(), body(propertyFields)], /INVENTORY_SETUP_BOOK_UNAVAILABLE/);
    const finishedProperty = {
      ...propertyFields, propertyType: "multifamily", addressLine1: "1 Example Street", locality: "Toronto",
      subdivisionCode: "ON", postalCode: "M5V 3L9", countryCode: "CA",
    };
    const completeProperty = [...propertyArgs.slice(0, 2), 1, propertyOperation, body(finishedProperty), null];
    await expectError(completeInventory, [...propertyArgs.slice(0, 4), body(finishedProperty), null], /INVENTORY_SETUP_CHANGED/);
    const property = await result(completeInventory, completeProperty);
    assert.match(property.propertyId, /^[a-f0-9-]{36}$/);
    assert.deepEqual(await result(completeInventory, completeProperty), property);
    assert.deepEqual(await result(readInventory, propertyArgs.slice(0, 2)), { revision: 0, fields: {}, operationKey: null });

    const rentalFields = { addressLine1: "24 Example Road", countryCode: "CA", firstAction: "find_renter" };
    const rentalArgs = [landlord.organizationId, "rental", 0, rentalOperation, body(rentalFields)];
    assert.deepEqual(await result(saveInventory, rentalArgs), { revision: 1 });
    assert.deepEqual(await result(readInventory, rentalArgs.slice(0, 2)), { revision: 1, fields: rentalFields, operationKey: rentalOperation });
    const rentalDetails = {
      property: {
        kind: "new", accountingBookId: null, legalName: "Draft landlord", entityType: "individual",
        name: "Private example house", addressLine1: "24 Example Road", addressLine2: "", locality: "Toronto",
        subdivisionCode: "ON", postalCode: "M5V 3L9", countryCode: "CA", timeZone: "America/Toronto",
      },
      space: {
        name: "Private example basement", type: "basement", bedrooms: 1, bathrooms: 1,
        entrance: "private", kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "",
      },
    };
    const completeRental = [landlord.organizationId, "rental", 1, rentalOperation, body(rentalDetails), "find_renter"];
    const rental = await result(completeInventory, completeRental);
    assert.match(rental.unitId, /^[a-f0-9-]{36}$/);
    assert.equal(rental.firstAction, "find_renter");
    assert.equal(await result("select public.get_rental_setup_first_action($1,$2) as result", [landlord.organizationId, rental.unitId]), "find_renter");
    await expectError(completeInventory, [...completeRental.slice(0, 5), "existing_renter"], /IDEMPOTENCY_CONFLICT/);

    const deferredRentalOperation = randomUUID();
    const deferredFields = { firstAction: "later" };
    assert.deepEqual(await result(saveInventory, [landlord.organizationId, "rental", 0, deferredRentalOperation, body(deferredFields)]), { revision: 1 });
    assert.deepEqual(await result(readInventory, [landlord.organizationId, "rental"]), {
      revision: 1, fields: deferredFields, operationKey: deferredRentalOperation,
    });
    const additionalRoom = (name) => body({
      property: { kind: "existing", propertyId: rental.propertyId }, space: { ...rentalDetails.space, name, type: "room" },
    });
    const laterArgs = [landlord.organizationId, "rental", 1, deferredRentalOperation, additionalRoom("Deferred room"), "later"];
    const deferredRental = await result(completeInventory, laterArgs);
    assert.equal(deferredRental.firstAction, "later");
    const readFirstAction = "select public.get_rental_setup_first_action($1,$2) as result";
    assert.equal(await result(readFirstAction, [landlord.organizationId, deferredRental.unitId]), "later");
    await expectError(completeInventory, [...laterArgs.slice(0, 5), null], /IDEMPOTENCY_CONFLICT/);
    await expectError(completeInventory, [...completeProperty.slice(0, 5), "later"], /INVALID_INVENTORY_SETUP_DRAFT/);

    const legacyArgs = [landlord.organizationId, "rental", 0, randomUUID(), additionalRoom("Unselected next step"), null];
    const legacyRental = await result(completeInventory, legacyArgs);
    assert.equal(Object.hasOwn(legacyRental, "firstAction"), false);
    await expectError(completeInventory, [...legacyArgs.slice(0, 5), "later"], /IDEMPOTENCY_CONFLICT/);
    assert.equal(await result(readFirstAction, [landlord.organizationId, legacyRental.unitId]), null);

    await db.exec("reset role");
    await db.query("delete from private.idempotency_records where organization_id in ($1,$2)", [professional.organizationId, landlord.organizationId]);
    await setFixtureActor(actor);
    assert.deepEqual(await result(completeInventory, completeProperty), property);
    assert.deepEqual(await result(completeInventory, completeRental), rental);
    assert.deepEqual(await result(completeInventory, laterArgs), deferredRental);
    assert.deepEqual(await result(completeInventory, legacyArgs), legacyRental);
    await setFixtureActor(outsider);
    await expectError(readInventory, [landlord.organizationId, "rental"], /INVENTORY_SETUP_UNAVAILABLE/);
    assert.equal(await result("select public.get_rental_setup_first_action($1,$2) as result", [landlord.organizationId, rental.unitId]), null);
    assert.equal(await result(readFirstAction, [landlord.organizationId, deferredRental.unitId]), null);
    await db.exec("reset role");
    assert.equal(await result("select count(*)::integer as result from public.units where organization_id=$1", [landlord.organizationId]), 3);
    assert.equal(await result("select count(*)::integer as result from audit.audit_events where organization_id=$1 and action_code='homeowner_rental.created' and resource_id=$2",
      [landlord.organizationId, deferredRental.unitId]), 1);
    assert.equal(await result("select count(*)::integer as result from public.rental_listings where organization_id=$1", [landlord.organizationId]), 0);
    assert.equal(await result("select count(*)::integer as result from public.tenancies where organization_id=$1", [landlord.organizationId]), 0);
    // Seed established publication evidence separately from the private-rental no-effects assertions.
    await db.query(`insert into public.rental_listings(organization_id,property_id,unit_id,title,rent_amount_minor,
      currency_code,available_on,country_code,status,published_at)
      values($1,$2,$3,'Previously published fixture',100000,'CAD',current_date,'CA','published',now())`,
      [landlord.organizationId, deferredRental.propertyId, deferredRental.unitId]);
    await setFixtureActor(actor);
    assert.equal(await result(readFirstAction, [landlord.organizationId, deferredRental.unitId]), null);
    assert.equal((await result(completeInventory, laterArgs)).firstAction, "later");
    return { organizationConsentReused: true, actorScopedDrafts: true, staleRevisionsBlocked: true, durableInventoryReceipts: true, rentalGoalPersisted: true };
  } finally {
    await db.exec("reset role; rollback");
  }
}
