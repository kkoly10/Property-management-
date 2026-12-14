import assert from "node:assert/strict";

// Run on the schema fixture only. Seed the backlog as data and exercise the shipped RPCs as their callers.
export async function validateOperationalQueues(db, { assertVisitRecovery = false } = {}) {
  const suffix = (number) => number.toString(16).padStart(12, "0");
  const replyId = (number) => `c3c31000-0000-4000-8000-${suffix(number)}`;
  const [admin, manager, owner, coOwner, org, entity, book, property, otherProperty, unit, otherUnit, membership,
    ownerEntity, coOwnerEntity, resident, person, household, tenancy, lease, receivable, listing, inquiry, otherInquiry, listedUnit] = Array.from(
    { length: 24 }, (_, index) => `c3c30000-0000-4000-8000-${suffix(index + 1)}`,
  );
  const session = "e9".repeat(32);
  const reference = "INQ-F1F1F1F1F1F1";
  const otherReference = "INQ-F2F2F2F2F2F2";
  const read = async (sql, values = []) => (await db.query(sql, values)).rows[0].result;
  const asActor = (actor) => db.exec(`reset role; set role authenticated; set local request.jwt.claim.sub='${actor}'`);
  const asProspect = () => db.exec("reset role; set local role service_role");
  const operatorThread = () => read("select public.manage_rental_conversation($1,'inquiry',$2) as result", [org, inquiry]);
  const prospectThread = (expected = reference) => read(
    "select public.access_rental_conversation($1,p_expected_reference=>$2) as result", [session, expected],
  );
  const operatorHistory = (before) => read(
    "select public.get_operator_rental_conversation_history($1,'inquiry',$2,$3) as result", [org, inquiry, before],
  );
  const prospectHistory = (before, expected = reference) => read(
    "select public.get_rental_prospect_conversation_history($1,$2,$3) as result", [session, expected, before],
  );
  await db.exec("reset role; begin");

  try {
    await db.exec(`
      insert into auth.users(id) values ('${admin}'),('${manager}'),('${owner}'),('${coOwner}'),('${resident}');
      insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,status,created_by)
      values ('${org}','Queue Fixture','ops-queue-fixture','US','en-US','America/New_York','property_manager','active','${admin}');
      insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status,trial_ends_at,current_period_start,current_period_end)
      values ('${org}','growth','US','trialing',now()+interval '30 days',now(),now()+interval '30 days');
      insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
      values ('${entity}','${org}','Queue Fixture LLC','Queue Fixture','US','company','active','${admin}');
      insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code,status,created_by)
      values ('${book}','${org}','${entity}','Operating book','USD','open','${admin}');
      insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,country_code,locality,postal_code,address_line1,time_zone,status,created_by)
      values
        ('${property}','${org}','${entity}','${book}',(select id from public.country_profiles where code='US_NATIONAL'),'Maple Court','multifamily','US','Richmond','23220','100 Main Street','America/New_York','active','${admin}'),
        ('${otherProperty}','${org}','${entity}','${book}',(select id from public.country_profiles where code='US_NATIONAL'),'Oak Court','multifamily','US','Richmond','23221','200 Main Street','America/New_York','active','${admin}');
      insert into public.units(id,organization_id,property_id,unit_code,unit_type)
      values ('${unit}','${org}','${property}','101','Apartment'), ('${listedUnit}','${org}','${property}','102','Apartment'),
        ('${otherUnit}','${org}','${otherProperty}','201','Apartment');
      insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values ('${membership}','${org}','${manager}','property_manager','active');
      insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values ('${org}','${membership}','${property}');
      insert into public.owner_entities(id,organization_id,display_name,entity_type) values
      ('${ownerEntity}','${org}','Owner A LLC','company'),('${coOwnerEntity}','${org}','Owner B LLC','company');
      insert into public.ownership_interests(organization_id,property_id,owner_entity_id,ownership_fraction,effective_from) values
      ('${org}','${property}','${ownerEntity}',0.5,current_date-30),('${org}','${property}','${coOwnerEntity}',0.5,current_date-30);
      insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status) values
      ('${owner}','${org}','owner_entity','${ownerEntity}','active'),('${coOwner}','${org}','owner_entity','${coOwnerEntity}','active');
      insert into public.people(id,organization_id,first_name,last_name,email)
      values ('${person}','${org}','Fixture','Resident','queue-resident@example.invalid');
      insert into public.households(id,organization_id,display_name,status) values ('${household}','${org}','Queue resident household','resident');
      insert into public.household_members(organization_id,household_id,person_id,is_primary_contact,is_financially_responsible)
      values ('${org}','${household}','${person}',true,true);
      insert into public.leases(id,organization_id,property_id,unit_id,household_id,country_profile_id,start_date,end_date,rent_amount_minor,currency_code,rent_frequency,status,created_by)
      values ('${lease}','${org}','${property}','${unit}','${household}',(select id from public.country_profiles where code='US_NATIONAL'),
        current_date-90,current_date+90,100000,'USD','monthly','active','${admin}');
      insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code)
      values ('${receivable}','${org}','${book}','QUEUE-TENTEST','USD');
      insert into public.tenancies(id,organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,status)
      values ('${tenancy}','${org}','${property}','${unit}','${household}','${lease}','${receivable}',current_date-90,'active');
      insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
      values ('${resident}','${org}','resident_person','${person}','active');
      insert into public.maintenance_requests(organization_id,property_id,unit_id,tenancy_id,public_reference,category,title,description,status,created_at,target_at,closed_at)
      select '${org}'::uuid,'${property}'::uuid,'${unit}'::uuid,'${tenancy}'::uuid,'OLD-'||n,'plumbing','Synthetic open request','Synthetic plumbing report',
        (case when n<=105 then 'awaiting_approval' else 'new' end)::public.maintenance_status,
        now()-interval '30 days'-make_interval(secs=>n/4),now()-interval '1 day',null
      from generate_series(1,150) s(n)
      union all
      select '${org}'::uuid,'${property}'::uuid,'${unit}'::uuid,'${tenancy}'::uuid,'NEW-'||n,'plumbing','Synthetic closed item','Synthetic plumbing resolved',
        'closed'::public.maintenance_status,now()-make_interval(secs=>n),null,now()
      from generate_series(1,100) s(n);
      insert into public.maintenance_requests(organization_id,property_id,unit_id,public_reference,category,title,description)
      values ('${org}','${otherProperty}','${otherUnit}','OUTSIDE-1','other','Out of scope request','This belongs to the other property');
      insert into public.work_orders(organization_id,maintenance_request_id,property_id,unit_id,public_reference,status,scope,estimated_cost_minor,currency_code,owner_approval_required,owner_approval_status,created_by)
      select organization_id,id,property_id,unit_id,'WO-'||public_reference,'awaiting_approval','Synthetic repair',15000,'USD',true,'pending','${admin}'
      from public.maintenance_requests where organization_id='${org}' and status='awaiting_approval';
      update public.owner_approval_requests a set requested_at=m.created_at
      from public.work_orders w join public.maintenance_requests m on m.id=w.maintenance_request_id
      where a.work_order_id=w.id and a.organization_id='${org}';
      insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,currency_code,available_on,country_code,status,published_at)
      values ('${listing}','${org}','${property}','${listedUnit}','Queue fixture listing',100000,'USD',current_date,'US','published',now());
      insert into public.rental_inquiries(id,organization_id,listing_id,property_id,unit_id,public_reference,first_name,last_name,email,question,status,verified_at)
      values
        ('${inquiry}','${org}','${listing}','${property}','${listedUnit}','${reference}','Fixture','Renter','inquiry@example.invalid','Is this rental available?','open',now()),
        ('${otherInquiry}','${org}','${listing}','${property}','${listedUnit}','${otherReference}','Another','Renter','other-inquiry@example.invalid','Is this rental available?','open',now());
      insert into private.rental_prospect_messages(id,organization_id,case_kind,case_id,author_key,body,operation_id,created_at)
      select ('c3c31000-0000-4000-8000-'||lpad(to_hex(n),12,'0'))::uuid,
        '${org}','inquiry','${inquiry}','renter','Reply '||n,gen_random_uuid(),now()-make_interval(secs=>n/3)
      from generate_series(1,185) s(n);
      insert into private.rental_prospect_messages(organization_id,case_kind,case_id,author_key,body,operation_id)
      values ('${org}','inquiry','${otherInquiry}','renter','Reply to a different inquiry',gen_random_uuid());
      insert into private.rental_prospect_access(organization_id,case_kind,case_id,challenge_hash,challenge_expires_at,session_hash,session_expires_at)
      values ('${org}','inquiry','${inquiry}',repeat('a',64),now()+interval '1 hour',encode(sha256(convert_to('${session}','UTF8')),'hex'),now()+interval '1 hour');
    `);

    const requestIds = await read(`
      select jsonb_object_agg(public_reference,id) as result
      from public.maintenance_requests where organization_id=$1
    `, [org]);
    const approval = await read(`
      select jsonb_build_object('id',a.id,'workOrderId',w.id) as result
      from public.owner_approval_requests a join public.work_orders w on a.work_order_id=w.id
      where a.owner_entity_id=$1 and w.public_reference='WO-OLD-105'
    `, [ownerEntity]);
    const otherMessageId = await read("select id as result from private.rental_prospect_messages where case_id=$1", [otherInquiry]);

    await asActor(manager);
    const maintenanceIds = [];
    let maintenanceAfter = null;
    do {
      const page = await read("select public.get_operator_maintenance_page($1,'open',$2,13) as result", [org, maintenanceAfter]);
      assert.deepEqual(page.summary, { open: 150, untriaged: 45, assigned: 105, overdue: 150, history: 100 });
      maintenanceIds.push(...page.items.map((item) => item.maintenanceRequestId));
      maintenanceAfter = page.nextId;
    } while (maintenanceAfter && maintenanceIds.length <= 150);
    assert.equal(maintenanceIds.length, 150);
    assert.equal(new Set(maintenanceIds).size, 150);
    assert.ok(maintenanceIds.includes(requestIds["OLD-150"]));

    const maintenance = await read("select public.get_operator_maintenance_detail($1,$2) as result", [org, requestIds["OLD-150"]]);
    assert.equal(maintenance.items[0].maintenanceRequestId, requestIds["OLD-150"]);
    const outside = await read("select public.get_operator_maintenance_detail($1,$2) as result", [org, requestIds["OUTSIDE-1"]]);
    assert.deepEqual(outside.items, []);
    const approvalsForWork = await read("select public.get_operator_work_order_approvals($1,$2,null,25) as result", [org, approval.workOrderId]);
    assert.equal(approvalsForWork.items.length, 2);
    assert.ok(approvalsForWork.items.some((item) => item.approvalRequestId === approval.id));
    const conversation = await operatorThread();
    assert.deepEqual([conversation.total, conversation.messages.length, conversation.nextId], [185, 100, replyId(100)]);
    assert.equal(conversation.messages[0].id, replyId(100));
    const messageIds = conversation.messages.map((message) => message.id);
    const historyPageSizes = [];
    let before = conversation.nextId;
    do {
      const page = await operatorHistory(before);
      historyPageSizes.push(page.messages.length);
      messageIds.push(...page.messages.map((message) => message.id));
      before = page.nextId;
    } while (before && messageIds.length <= 185);
    assert.deepEqual(historyPageSizes, [40, 40, 5]);
    assert.equal(messageIds.length, 185);
    assert.equal(new Set(messageIds).size, 185);
    assert.equal(messageIds[100], replyId(138));
    assert.equal(messageIds.at(-5), replyId(183));
    assert.equal(await operatorHistory(otherMessageId), null);

    await asActor(owner);
    const approvalIds = [];
    let approvalAfter = null;
    do {
      const page = await read("select public.get_owner_approval_page('pending',$1,17) as result", [approvalAfter]);
      assert.deepEqual(page.summary, { pending: 105, history: 0 });
      assert.ok(page.items.every((item) => item.ownerEntityId === ownerEntity));
      approvalIds.push(...page.items.map((item) => item.approvalRequestId));
      approvalAfter = page.nextId;
    } while (approvalAfter && approvalIds.length <= 105);
    assert.equal(approvalIds.length, 105);
    assert.equal(new Set(approvalIds).size, 105);
    const ownApproval = await read("select public.get_owner_approval_detail($1) as result", [approval.id]);
    assert.equal(ownApproval.items[0].approvalRequestId, approval.id);

    await asActor(coOwner);
    const otherApproval = await read("select public.get_owner_approval_detail($1) as result", [approval.id]);
    assert.deepEqual(otherApproval.items, []);

    await asActor(resident);
    const history = await read("select public.get_resident_maintenance_page('history',null,19) as result");
    assert.deepEqual(history.summary, { open: 150, history: 100 });
    assert.equal(history.items.length, 19);
    assert.ok(history.nextId);
    const residentDetail = await read("select public.get_resident_maintenance_detail($1) as result", [requestIds["OLD-105"]]);
    assert.equal(residentDetail.items[0].maintenanceRequestId, requestIds["OLD-105"]);
    assert.ok(!Object.hasOwn(residentDetail.items[0], "workOrder"));
    const deniedDetail = await read("select public.get_resident_maintenance_detail($1) as result", [requestIds["OUTSIDE-1"]]);
    assert.deepEqual(deniedDetail.items, []);

    await asProspect();
    const prospect = await prospectThread();
    assert.deepEqual([prospect.total, prospect.messages, prospect.nextId], [185, conversation.messages, replyId(100)]);
    const prospectOlder = await prospectHistory(prospect.nextId);
    assert.equal(prospectOlder.messages.length, 40);
    assert.equal(prospectOlder.nextId, replyId(138));
    assert.equal(await prospectThread(otherReference), null);
    assert.equal(await prospectHistory(prospect.nextId, otherReference), null);

    await db.exec("reset role; savepoint reply_count_boundary");
    for (const total of [101, 100]) {
      await db.exec("reset role");
      await db.query(`delete from private.rental_prospect_messages where organization_id=$1 and case_kind='inquiry' and case_id=$2
        and id in (select id from private.rental_prospect_messages where organization_id=$1 and case_kind='inquiry' and case_id=$2
          order by created_at desc,id desc offset $3)`, [org, inquiry, total]);
      const nextId = total === 101 ? replyId(100) : null;
      const expected = [total, conversation.messages, nextId];
      const onlyOlderReply = { id: replyId(99), author: "renter", body: "Reply 99" };

      await asActor(manager);
      const operator = await operatorThread();
      assert.deepEqual([operator.total, operator.messages, operator.nextId], expected);
      const operatorOlder = await operatorHistory(replyId(100));
      assert.deepEqual(operatorOlder.messages.map(({ id, author, body }) => ({ id, author, body })), nextId ? [onlyOlderReply] : []);
      assert.equal(operatorOlder.nextId, null);

      await asProspect();
      const renter = await prospectThread();
      assert.deepEqual([renter.total, renter.messages, renter.nextId], expected);
      assert.deepEqual(await prospectHistory(replyId(100)), operatorOlder);
    }
    await db.exec("rollback to reply_count_boundary; release reply_count_boundary");

    if (assertVisitRecovery) {
      await db.exec("reset role");
      const vendor = await read("insert into public.vendors(organization_id,display_name) values($1,'Fixture vendor') returning id as result", [org]);
      const visitOrder = await read(`insert into public.work_orders(organization_id,maintenance_request_id,property_id,unit_id,
          vendor_id,public_reference,status,scope,scheduled_start,scheduled_end,estimated_cost_minor,currency_code,
          owner_approval_required,owner_approval_status,created_by)
        values($1,$2,$3,$4,$5,'WO-VISIT-RECOVERY','scheduled','Synthetic rescheduling fixture',
          now()-interval '2 hours',now()-interval '1 hour',15000,'USD',true,'pending',$6) returning id as result`,
      [org,requestIds["OLD-150"],property,unit,vendor,admin]);
      const visitHistory = () => read("select public.get_operator_work_order_visit_history($1,$2,null) as result", [org,visitOrder]);
      const nextOperation = () => read("select gen_random_uuid() as result");
      const visitChange = (version, action, key, reason, start = null, end = null) => read(
        "select public.record_work_order_visit_change($1,$2,$3,$4,$5,$6,$7,$8) as result", [org,visitOrder,version,key,action,reason,start,end],
      );
      const expectError = async (fn, pattern) => {
        await db.exec("savepoint visit_negative");
        try { await assert.rejects(fn, pattern); } finally { await db.exec("rollback to visit_negative; release visit_negative"); }
      };
      const operation = await nextOperation();
      await asActor(coOwner);
      await expectError(() => visitChange(1,"no_show",operation,"Vendor missed the scheduled appointment"), /ORGANIZATION_SCOPE_DENIED/);
      await asActor(manager);
      const missed = await visitChange(1,"no_show",operation,"Vendor missed the scheduled appointment");
      assert.deepEqual([missed.status,missed.version,missed.replayed], ["accepted",2,false]);
      const replay = await visitChange(1,"no_show",operation,"Vendor missed the scheduled appointment");
      assert.equal(replay.eventId,missed.eventId);
      assert.equal(replay.replayed,true);
      await expectError(() => visitChange(1,"no_show",operation,"Different reason"), /IDEMPOTENCY_CONFLICT/);
      const staleOperation = await nextOperation();
      await expectError(() => visitChange(1,"parts_delay",staleOperation,"Stale update"), /WORK_ORDER_VERSION_CONFLICT/);
      assert.ok((await visitHistory()).events[0].previousStart, "No-show discarded the preceding appointment window.");
      const overdueRequest = await read("select public.get_operator_maintenance_detail($1,$2) as result", [org,requestIds["OLD-150"]]);
      assert.equal(overdueRequest.items[0].workOrder.scheduledStart,null);
      assert.equal(overdueRequest.items[0].workOrder.ownerApprovalStatus,"pending");

      const start = await read("select (now()+interval '1 day')::text as result");
      const end = await read("select (now()+interval '25 hours')::text as result");
      const scheduled = await visitChange(2,"reschedule",await nextOperation(),"Confirmed replacement window",start,end);
      assert.equal(scheduled.status,"scheduled");
      const began = await read("select public.transition_work_order($1,$2,'start',null,null,null,null,null,null,$3::text) as result",
        [visitOrder,scheduled.version,await nextOperation()]);
      const waiting = await visitChange(began.version,"parts_delay",await nextOperation(),"Fixture replacement part is backordered");
      assert.equal(waiting.status,"in_progress");
      assert.equal((await visitHistory()).latestAction,"parts_delay");
      await asActor(resident);
      const message = await read("select public.get_resident_work_order_visit_update($1) as result", [requestIds["OLD-150"]]);
      assert.equal(message.action,"parts_delay");
      assert.ok(!Object.hasOwn(message,"reason") && !Object.hasOwn(message,"actorUserId"));
      await asActor(manager);
      const resumed = await visitChange(waiting.version,"resume_after_parts",await nextOperation(),"Replacement part arrived and the repair resumed");
      assert.equal(resumed.status,"in_progress");
      assert.equal((await visitHistory()).events.length,4);
      await asActor(resident);
      assert.equal((await read("select public.get_resident_work_order_visit_update($1) as result", [requestIds["OLD-150"]])).action,"resume_after_parts");
      await db.exec("reset role");
      const trace = await read(`select jsonb_build_object(
        'audit',(select count(*) from audit.audit_events where resource_id=$1 and action_code='work_order.visit_recorded'),
        'outbox',(select count(*) from private.outbox_events where aggregate_id=$1 and event_type='work_order.visit_recorded'),
        'approvals',(select count(*) from public.owner_approval_requests where work_order_id=$1 and status='pending')
      ) as result`, [visitOrder]);
      assert.deepEqual(trace, { audit: 4, outbox: 4, approvals: 2 });
      await db.query("update public.organization_memberships set status='revoked' where id=$1", [membership]);
      await asActor(manager);
      const revokedOperation = await nextOperation();
      await expectError(() => visitChange(resumed.version,"parts_delay",revokedOperation,"Revoked staff cannot record a visit"), /ORGANIZATION_SCOPE_DENIED/);
    }
    return {
      scopedRepairs: maintenanceIds.length, scopedOwnerApprovals: approvalIds.length,
      historyTotal: history.summary.history, scopedThreadMessages: messageIds.length,
      ...(assertVisitRecovery && { visitRecovery: { noShow: true, rescheduled: true, partsDelayAndResume: true, residentRedaction: true, revokedDenied: true } }),
    };
  } finally {
    await db.exec("rollback; reset role");
  }
}
