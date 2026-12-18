// 20261218230000: a resident or owner whose portal access starts after an announcement was published
// receives the recent announcements their audience rules cover, without any notification.
export async function validateLateAnnouncementRecipients(db, { assert, organizationId, propertyId, admin, resident, ownerA }) {
  await db.exec("reset role; begin");
  try {
    const otherProperty = (await db.query(`insert into public.properties(organization_id,operating_entity_id,accounting_book_id,
        country_profile_id,name,property_type,country_code,address_line1,time_zone)
      select organization_id,operating_entity_id,accounting_book_id,country_profile_id,'Late recipient other building',
        property_type,country_code,address_line1,time_zone
      from public.properties where id=$1 returning id`, [propertyId])).rows[0].id;
    const notice = async (title, audience, property, daysAgo) => (await db.query(`insert into public.announcements(
        organization_id,property_id,title,body_text,locale,audience_type,status,created_by,published_at)
      values ($1,$2,$3,'Fixture body.','en-US',$4,'published',$5,now()-make_interval(days=>$6)) returning id`,
      [organizationId, property, title, audience, admin, daysAgo])).rows[0].id;
    const ids = {
      recentBuilding: await notice("Recent building notice", "property_residents", propertyId, 10),
      recentWorkspace: await notice("Recent workspace notice", "organization_residents", null, 30),
      oldBuilding: await notice("Old building notice", "property_residents", propertyId, 120),
      otherBuilding: await notice("Other building notice", "property_residents", otherProperty, 5),
      selected: await notice("Selected tenancy notice", "selected_tenancies", propertyId, 5),
      owners: await notice("Owner notice", "owners", propertyId, 5),
      otherOwners: await notice("Other building owner notice", "owners", otherProperty, 5),
    };
    const jobsBefore = (await db.query("select count(*)::int as n from private.notification_jobs")).rows[0].n;
    const rejoin = async (user, type) => {
      await db.query("update public.user_relationships set status='revoked' where user_id=$1 and organization_id=$2 and relationship_type=$3 and status='active'",
        [user, organizationId, type]);
      await db.query("update public.user_relationships set status='active' where user_id=$1 and organization_id=$2 and relationship_type=$3 and status='revoked'",
        [user, organizationId, type]);
    };
    const received = async (user) => (await db.query(`select a.title from public.announcement_deliveries d
      join public.announcements a on a.id=d.announcement_id where d.recipient_user_id=$1 and a.id=any($2::uuid[])
        and d.delivery_status='delivered' and d.delivered_at is not null order by a.title`,
      [user, Object.values(ids)])).rows.map((row) => row.title);

    await rejoin(resident, "resident_person");
    assert(JSON.stringify(await received(resident)) === JSON.stringify(["Recent building notice", "Recent workspace notice"]),
      "A resident who joined after publishing did not get exactly the recent announcements for their building and workspace: "
        + JSON.stringify(await received(resident)));
    await rejoin(ownerA, "owner_entity");
    assert(JSON.stringify(await received(ownerA)) === JSON.stringify(["Owner notice"]),
      "An owner who joined after publishing did not get exactly the recent owner announcement for their property: "
        + JSON.stringify(await received(ownerA)));
    await rejoin(resident, "resident_person");
    const count = (await db.query("select count(*)::int as n from public.announcement_deliveries where announcement_id=any($1::uuid[])",
      [Object.values(ids)])).rows[0].n;
    assert(count === 3, `Reactivating a relationship duplicated announcement receipts (${count}).`);
    const jobsAfter = (await db.query("select count(*)::int as n from private.notification_jobs")).rows[0].n;
    assert(jobsAfter === jobsBefore, "Catching a new recipient up on announcements queued notifications.");

    await db.exec(`set role authenticated; set request.jwt.claim.sub='${resident}'; set request.jwt.claim.aal='aal1'`);
    const page = (await db.query("select public.get_recipient_announcement_workspace() as result")).rows[0].result;
    const titles = JSON.stringify(page);
    assert(titles.includes("Recent building notice") && titles.includes("Recent workspace notice") && !titles.includes("Old building notice"),
      "The resident portal did not list the announcements the late joiner received.");
    await db.exec("reset role");
    return { residentReceipts: 2, ownerReceipts: 1, notificationsQueued: 0 };
  } finally {
    await db.exec("rollback");
    await db.exec("reset role");
  }
}
