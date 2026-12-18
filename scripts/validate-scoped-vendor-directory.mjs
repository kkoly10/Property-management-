/**
 * 20261219030000: a maintenance coordinator limited to some properties sees the organization's vendors
 * and can assign them, but cannot add or change one, and sees only their own buildings' work counts.
 *
 * Driven as the property-scoped coordinator, a workspace admin, a scoped technician and the same
 * coordinator after their access ends. Everything runs in one rolled-back transaction.
 */
export async function validateScopedVendorDirectory(db, {
  assert, expectDatabaseError, organizationId, otherOrganizationId, propertyId, vendorId, admin, coordinator,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const directory = (user) => as(user).then(() => result("select public.get_operator_vendor_directory($1) as result", [organizationId]));
  const page = (user) => as(user).then(() => result(
    "select public.get_operator_vendor_management_page($1,'all',null,50) as result", [organizationId]));
  const detail = (user) => as(user).then(() => result(
    "select public.get_operator_vendor_management_detail($1,$2) as result", [organizationId, vendorId]));
  let refusals = 0;
  const refuse = async (label, thunk, message) => {
    await db.exec("savepoint scoped_vendor_refusal");
    try {
      await expectDatabaseError(thunk, message);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    } finally {
      await db.exec("rollback to savepoint scoped_vendor_refusal; release savepoint scoped_vendor_refusal");
    }
    refusals += 1;
  };
  const technician = "73000000-0000-4000-8000-000000000001";

  await db.exec("reset role; begin");
  try {
    // A second building the coordinator does not cover, with one of this vendor's jobs on it.
    const otherProperty = (await db.query(`insert into public.properties(organization_id,operating_entity_id,accounting_book_id,
        country_profile_id,name,property_type,country_code,address_line1,time_zone)
      select organization_id,operating_entity_id,accounting_book_id,country_profile_id,'Scoped vendor other building',
        property_type,country_code,address_line1,time_zone
      from public.properties where id=$1 returning id`, [propertyId])).rows[0].id;
    const request = (await db.query(`select r.id from public.maintenance_requests r
      where r.organization_id=$1 and not exists(select 1 from private.maintenance_request_dispositions d where d.request_id=r.id)
      order by r.created_at limit 1`, [organizationId])).rows[0].id;
    await db.query(`insert into public.work_orders(organization_id,maintenance_request_id,property_id,vendor_id,public_reference,status,scope,created_by)
      values ($1,$2,$3,$4,'WO-SCOPEDVENDOR1','closed','Other building fixture job',$5)`, [organizationId, request, otherProperty, vendorId, admin]);
    await db.query("insert into auth.users(id) values ($1)", [technician]);
    const techMembership = (await db.query(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values ($1,$2,'maintenance_technician','active') returning id`, [organizationId, technician])).rows[0].id;
    await db.query("insert into public.membership_property_scopes(organization_id,membership_id,property_id) values ($1,$2,$3)",
      [organizationId, techMembership, propertyId]);
    const truth = (await db.query(`select
        (select count(*)::int from public.vendors where organization_id=$1 and status='active') as active,
        (select count(*)::int from public.vendors where organization_id=$1) as total,
        (select count(*)::int from public.work_orders where organization_id=$1 and vendor_id=$2) as all_jobs,
        (select count(*)::int from public.work_orders where organization_id=$1 and vendor_id=$2 and property_id=$3) as my_jobs`,
      [organizationId, vendorId, propertyId])).rows[0];
    assert(truth.active > 0 && truth.my_jobs > 0 && truth.all_jobs === truth.my_jobs + 1,
      `Scoped vendor fixture is not what the test needs: ${JSON.stringify(truth)}`);

    // The scoped coordinator now sees every active vendor, so the work-order form can assign one.
    const list = await directory(coordinator);
    assert(list.length === truth.active && list.some((vendor) => vendor.vendorId === vendorId)
      && list.every((vendor) => vendor.status === "active"),
      `A property-scoped coordinator did not see the organization's active vendors: ${JSON.stringify(list)}`);

    // The directory page: every vendor, read-only, counts limited to their building.
    const scopedPage = await page(coordinator);
    assert(scopedPage.summary.all === truth.total && scopedPage.canManage === false
      && scopedPage.items.every((vendor) => vendor.canManage === false),
      `The scoped coordinator's directory page is wrong: ${JSON.stringify(scopedPage.summary)} canManage=${scopedPage.canManage}`);
    const scopedCard = scopedPage.items.find((vendor) => vendor.vendorId === vendorId);
    assert(scopedCard && scopedCard.workOrderCount === truth.my_jobs,
      `The scoped coordinator saw another building's work for the vendor: ${JSON.stringify(scopedCard)}`);
    const scopedDetail = await detail(coordinator);
    assert(scopedDetail && scopedDetail.vendorId === vendorId && scopedDetail.canManage === false
      && scopedDetail.workOrderCount === truth.my_jobs,
      `The scoped coordinator's vendor detail is wrong: ${JSON.stringify(scopedDetail)}`);

    // The workspace admin still sees all of it and may manage it.
    const adminPage = await page(admin);
    const adminCard = adminPage.items.find((vendor) => vendor.vendorId === vendorId);
    assert(adminPage.canManage === true && adminCard?.canManage === true && adminCard.workOrderCount === truth.all_jobs,
      `The admin's vendor directory changed: ${JSON.stringify(adminCard)}`);
    assert((await directory(admin)).length === truth.active, "The admin's active vendor list changed.");

    // Adding or changing a vendor is still workspace-wide work.
    await as(coordinator);
    await refuse("scoped coordinator adds a vendor", () => db.query(
      "select public.create_vendor($1,'Scoped rogue vendor',null,null,'scoped-vendor-create-0001')", [organizationId]),
    "ORGANIZATION_SCOPE_DENIED");
    await refuse("scoped coordinator archives a vendor", () => db.query(
      "select public.update_vendor($1,$2,'Renamed by scoped coordinator',null,null,'archived','scoped-vendor-update-0001')",
      [organizationId, vendorId]), "ORGANIZATION_SCOPE_DENIED");

    // Another organization's vendors stay out of reach.
    await refuse("scoped coordinator reads another organization's vendors", () => db.query(
      "select public.get_operator_vendor_directory($1)", [otherOrganizationId]), "ORGANIZATION_SCOPE_DENIED");

    // A technician at the same building gains nothing: they work jobs, they do not dispatch them.
    assert((await directory(technician)).length === 0, "A technician saw the vendor directory.");
    const techPage = await page(technician);
    assert(techPage.summary.all === 0 && techPage.items.length === 0, "A technician saw the vendor directory page.");
    assert((await detail(technician)) === null, "A technician read a vendor's detail.");

    // Ending the coordinator's access ends the directory with it.
    await db.exec("reset role");
    await db.query("update public.organization_memberships set ends_at=now()-interval '1 minute', starts_at=now()-interval '1 day' where organization_id=$1 and user_id=$2",
      [organizationId, coordinator]);
    await as(coordinator);
    await refuse("coordinator whose access ended lists vendors", () => db.query(
      "select public.get_operator_vendor_directory($1)", [organizationId]), "ORGANIZATION_SCOPE_DENIED");
    await refuse("coordinator whose access ended reads a vendor", () => db.query(
      "select public.get_operator_vendor_management_detail($1,$2)", [organizationId, vendorId]), "ORGANIZATION_SCOPE_DENIED");
  } finally {
    await db.exec("rollback; reset role");
  }
  return { scopedReads: 4, refusals, emptyReaders: 3 };
}
