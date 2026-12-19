// Staff profile photos: a staff member uploads their own photo through the scanned document pipeline;
// colleagues and residents with a request assigned to that person see it only once the scan is clean.
export async function validateStaffProfilePhotos(db, {
  assert, expectDatabaseError, organizationId, propertyId, tenancyId, admin, resident, coordinator,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const asWorker = () => db.exec("reset role; set role service_role; set request.jwt.claim.sub=''");
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const refuse = async (thunk, message) => {
    await db.exec("savepoint staff_photo_refusal");
    try { await expectDatabaseError(thunk, message); } finally {
      await db.exec("rollback to savepoint staff_photo_refusal; release savepoint staff_photo_refusal");
    }
  };
  const technician = "73000000-0000-4000-8000-000000000001";
  const colleague = "73000000-0000-4000-8000-000000000002";
  const outsider = "73000000-0000-4000-8000-000000000003";
  const techMembership = "74000000-0000-4000-8000-000000000001";
  const colleagueMembership = "74000000-0000-4000-8000-000000000002";

  await db.exec("reset role; begin");
  try {
    await db.query("update public.maintenance_requests set created_at=created_at-interval '2 days' where reported_by_user_id=$1", [resident]);
    for (const user of [technician, colleague, outsider]) await db.query("insert into auth.users(id) values ($1)", [user]);
    await db.query("update public.profiles set display_name='Marcus Delgado Tran' where user_id=$1", [technician]);
    await db.query("update public.profiles set display_name='sam@example.test' where user_id=$1", [colleague]);
    await db.query(`insert into public.organization_memberships(id,organization_id,user_id,role_code,status) values
      ($1,$3,$4,'maintenance_technician','active'),($2,$3,$5,'maintenance_technician','active')`,
    [techMembership, colleagueMembership, organizationId, technician, colleague]);
    await db.query(`insert into public.membership_property_scopes(organization_id,membership_id,property_id) values ($1,$2,$4),($1,$3,$4)`,
      [organizationId, techMembership, colleagueMembership, propertyId]);

    const grant = (key, membership = techMembership, type = "staff_profile_photo", mime = "image/jpeg") => result(
      `select public.create_document_upload_grant($1,'organization_membership',$2,$3,'Profile photo','me.jpg',$4,90000,$5) as result`,
      [organizationId, membership, type, mime, key]);
    const finalize = async (user, grantId, key) => {
      await asWorker();
      return (await result("select public.finalize_document($1,$2,$3,$4) as result", [user, grantId, "b".repeat(64), key])).documentId;
    };
    const setPhoto = (membership, documentId, key) => result(
      "select public.set_staff_profile_photo($1,$2,$3,$4) as result", [organizationId, membership, documentId, key]);
    const photoFile = (membership) => result("select public.get_staff_photo_file($1) as result", [membership]);
    const scan = async (documentId, status) => {
      await db.exec("reset role");
      await db.query("update public.document_versions set upload_status=$2 where document_id=$1", [documentId, status]);
    };

    // Only the person uploads a photo for their own membership.
    await as(colleague);
    await refuse(() => grant("staff-photo-grant-other"), "PARENT_SCOPE_DENIED");
    await as(technician);
    const first = await grant("staff-photo-grant-0001");
    const photoId = await finalize(technician, first.grantId, "staff-photo-final-0001");
    assert(photoId, "The technician's photo could not be finalized.");

    // Setting it while the scan runs is allowed; nobody sees it yet.
    await as(technician);
    const set = await setPhoto(techMembership, photoId, "staff-photo-set-00001");
    const replay = await setPhoto(techMembership, photoId, "staff-photo-set-00001");
    assert(set.documentId === photoId && set.uploadStatus === "quarantined" && replay.documentId === photoId,
      `Setting a photo during its scan returned ${JSON.stringify(set)}.`);
    await refuse(() => setPhoto(techMembership, null, "staff-photo-set-00001"), "IDEMPOTENCY_CONFLICT");
    await refuse(() => photoFile(techMembership), "STAFF_PHOTO_NOT_FOUND");

    // The resident's request is assigned to the technician: a first name and initial, no photo yet.
    await as(resident);
    const requestId = (await result(`select public.submit_maintenance_request($1,'plumbing','Shower drains slowly',
      'Water pools in the shower for several minutes after use.','medium',null,'[]'::jsonb,array[]::uuid[],'staff-photo-request-1') as result`,
    [tenancyId])).maintenanceRequestId;
    await as(coordinator);
    const version = (await result("select public.get_operator_maintenance_detail($1,$2) as result", [organizationId, requestId])).items[0].version;
    await result("select public.assign_maintenance_request($1,$2,$3,$4,'staff-photo-assign-01') as result",
      [organizationId, requestId, techMembership, version]);
    await as(resident);
    const pending = (await result("select public.get_resident_maintenance_detail($1) as result", [requestId])).assignedStaff;
    assert(pending && pending.name === "Marcus T." && pending.role === "technician" && pending.hasPhoto === false
      && pending.membershipId === techMembership, `The resident saw ${JSON.stringify(pending)} before the scan finished.`);
    await refuse(() => photoFile(techMembership), "STAFF_PHOTO_NOT_FOUND");

    // A clean scan releases the photo to the resident and to colleagues, and to no one else.
    await scan(photoId, "clean");
    await as(resident);
    const clean = (await result("select public.get_resident_maintenance_detail($1) as result", [requestId])).assignedStaff;
    const file = await photoFile(techMembership);
    assert(clean.hasPhoto === true && file.documentId === photoId && file.mimeType === "image/jpeg"
      && file.storageBucket === "private-documents", `The resident could not open the clean photo: ${JSON.stringify(file)}.`);
    await as(colleague);
    assert((await photoFile(techMembership)).documentId === photoId, "A colleague could not see the technician's photo.");
    const directory = await result("select public.get_staff_photos($1) as result", [organizationId]);
    assert(directory.membershipId === colleagueMembership && directory.publicName === null
      && directory.membersWithPhoto.includes(techMembership) && !directory.membersWithPhoto.includes(colleagueMembership),
    `The staff photo directory was ${JSON.stringify(directory)}; an email address must never become a public name.`);
    await as(outsider);
    await refuse(() => photoFile(techMembership), "STAFF_PHOTO_NOT_FOUND");
    await refuse(() => result("select public.get_staff_photos($1) as result", [organizationId]), "ORGANIZATION_SCOPE_DENIED");

    // Someone else cannot set it; a workspace manager can only take it down.
    await as(colleague);
    await refuse(() => setPhoto(techMembership, null, "staff-photo-colleague-1"), "STAFF_PHOTO_SCOPE_DENIED");
    await as(admin);
    await refuse(() => setPhoto(techMembership, photoId, "staff-photo-admin-set1"), "STAFF_PHOTO_SCOPE_DENIED");

    // Only a staff photo the person uploaded for this membership, and never one the scan rejected.
    await as(technician);
    const document = await grant("staff-photo-grant-doc1", techMembership, "general", "image/png");
    const notPhoto = await finalize(technician, document.grantId, "staff-photo-final-doc1");
    await as(technician);
    await refuse(() => setPhoto(techMembership, notPhoto, "staff-photo-not-photo1"), "STAFF_PHOTO_NOT_USABLE");
    const second = await grant("staff-photo-grant-0002");
    const rejectedId = await finalize(technician, second.grantId, "staff-photo-final-0002");
    await scan(rejectedId, "rejected");
    await as(technician);
    await refuse(() => setPhoto(techMembership, rejectedId, "staff-photo-rejected1"), "STAFF_PHOTO_REJECTED");

    // Taken down by a manager: the resident goes back to the name alone.
    await as(admin);
    const removed = await setPhoto(techMembership, null, "staff-photo-remove-001");
    assert(removed.documentId === null, "A workspace manager could not take a staff photo down.");
    await as(resident);
    const after = (await result("select public.get_resident_maintenance_detail($1) as result", [requestId])).assignedStaff;
    assert(after.hasPhoto === false && after.name === "Marcus T.", "A removed photo was still shown to the resident.");
    await refuse(() => photoFile(techMembership), "STAFF_PHOTO_NOT_FOUND");
    await db.exec("reset role");
    const trail = (await db.query(`select count(*)::int as n from audit.audit_events
      where action_code='staff.profile_photo_changed' and resource_id=$1`, [techMembership])).rows[0].n;
    assert(trail === 2, `Expected two audited photo changes, found ${trail}.`);

    // Anyone signed in sets their own name; an address is never accepted as one.
    const setName = (name, key) => result('select public.set_my_display_name($1,$2) as result', [name, key]);
    await as(colleague);
    const named = await setName('  Sam   Rivera ', 'display-name-0001');
    const namedReplay = await setName('  Sam   Rivera ', 'display-name-0001');
    assert(named.displayName === 'Sam Rivera' && named.publicName === 'Sam R.' && named.changed === true && namedReplay.idempotentReplay === true,
      'The colleague could not set a name.');
    await refuse(() => setName('Sam Other', 'display-name-0001'), 'IDEMPOTENCY_CONFLICT');
    await refuse(() => setName('sam@example.test', 'display-name-0002'), 'DISPLAY_NAME_INVALID');
    await refuse(() => setName('   ', 'display-name-0003'), 'DISPLAY_NAME_LENGTH');
    await refuse(() => setName('x'.repeat(81), 'display-name-0004'), 'DISPLAY_NAME_LENGTH');
    assert((await setName('Sam Rivera', 'display-name-0005')).changed === false, 'An unchanged name was rewritten.');
    assert((await result('select public.get_staff_photos($1) as result', [organizationId])).publicName === 'Sam R.',
      'The new name did not reach the staff photo page.');
    await db.exec("reset role; set role anon");
    await refuse(() => setName('Anon Person', 'display-name-anon'), 'permission denied');
    await db.exec('reset role');
    assert(Number((await db.query("select count(*)::int as n from audit.audit_events where action_code='profile.display_name_changed' and actor_user_id=$1", [colleague])).rows[0].n) === 1,
      'Setting a name must write exactly one audit row.');

    // Revoked staff are no longer shown, even to a resident whose request they worked.
    await db.exec("reset role");
    await db.query("update public.organization_memberships set profile_photo_document_id=$2 where id=$1", [techMembership, photoId]);
    await as(resident);
    assert((await photoFile(techMembership)).documentId === photoId, "The restored photo should be visible before access is revoked.");
    await db.exec("reset role");
    await db.query("update public.organization_memberships set status='revoked' where id=$1", [techMembership]);
    await as(resident);
    await refuse(() => photoFile(techMembership), "STAFF_PHOTO_NOT_FOUND");
    assert(!(await result("select public.get_resident_maintenance_detail($1) as result", [requestId])).assignedStaff,
      "A revoked staff member was still shown to the resident.");
    await db.exec("reset role");

    // A suspended staff member can no longer change their photo.
    await db.query("update public.organization_memberships set status='suspended' where id=$1", [techMembership]);
    await as(technician);
    await refuse(() => setPhoto(techMembership, photoId, "staff-photo-suspended"), "STAFF_PHOTO_SCOPE_DENIED");
  } finally {
    await db.exec("reset role; rollback");
  }
  return { residentSeesAssignedStaff: true, scanGatesPhoto: true, emailNeverShown: true, ownNameSettable: true };
}
