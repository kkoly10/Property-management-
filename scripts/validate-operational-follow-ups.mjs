import { randomUUID } from "node:crypto";

export async function validateOperationalFollowUps(db, {
  assert, expectDatabaseError, organizationId, propertyId, otherOrganizationId, admin, resident, workOrderId, conversationId,
}) {
  const temporaryStaff = randomUUID();
  const temporaryMembership = randomUUID();
  const actor = async (userId) => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [userId]);
  };
  const get = (kind, id) => db.query("select public.get_operational_follow_up($1,$2,$3) as result", [organizationId, kind, id]);
  const record = (kind, id, revision, operation, assignee, waiting, dueOn = "2025-01-15") =>
    db.query("select public.record_operational_follow_up($1,$2,$3,$4,$5,$6,$7,$8) as result",
      [organizationId, kind, id, revision, operation, assignee, dueOn, waiting]);
  const attention = async (org = organizationId) =>
    (await db.query("select public.get_operational_attention_page($1) as result", [org])).rows[0].result;


  await db.exec("reset role");
  // The broader lifecycle fixture may have closed this tenancy conversation before qualification.
  await db.query("update public.conversations set status='open' where id=$1", [conversationId]);
  await db.query("insert into auth.users(id,email) values($1,'follow-up-fixture@example.invalid')", [temporaryStaff]);
  await db.query(`insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
    values($1,$2,$3,'maintenance_coordinator','active')`, [temporaryMembership, organizationId, temporaryStaff]);
  await db.query("insert into public.membership_property_scopes(organization_id,membership_id,property_id) values($1,$2,$3)",
    [organizationId, temporaryMembership, propertyId]);
  await actor(admin);
  const initial = (await get("work_order", workOrderId)).rows[0].result;
  assert(initial.revision===0 && initial.isOpen && initial.candidates.some((option) => option.membershipId===temporaryMembership),
    "The exact active case did not expose its eligible scoped staff.");
  const operation = randomUUID();
  const first = (await record("work_order", workOrderId, 0, operation, temporaryMembership, "vendor")).rows[0].result;
  const replay = (await record("work_order", workOrderId, 0, operation, temporaryMembership, "vendor")).rows[0].result;
  assert(first.revision===1 && JSON.stringify(first)===JSON.stringify(replay), "Same operation did not replay the original receipt.");
  await expectDatabaseError(() => record("work_order", workOrderId, 0, operation, temporaryMembership, "owner"), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => record("work_order", workOrderId, 0, randomUUID(), null, null), "FOLLOW_UP_REVISION_CONFLICT");
  await expectDatabaseError(() => record("conversation", conversationId, 0, randomUUID(), temporaryMembership, "resident"), "FOLLOW_UP_ASSIGNEE_UNAVAILABLE");

  await record("conversation", conversationId, 0, randomUUID(), null, "resident", null);
  const page = await attention();
  const conversation = page.items.find((item) => item.kind==="conversation" && item.resourceId===conversationId);
  assert(page.items.some((item) => item.resourceId===workOrderId && item.overdue)
    && conversation?.assigneeLabel===null && conversation.dueOn===null && !conversation.overdue
    && page.count>=page.items.length, "Attention projection omitted the open exact cases or their independent count.");
  await expectDatabaseError(() => db.query("select public.get_conversation_detail($1,$2)", [otherOrganizationId, conversationId]), "CONVERSATION_NOT_FOUND");
  await actor(resident);
  await expectDatabaseError(() => get("conversation", conversationId), "ORGANIZATION_SCOPE_DENIED");
  await expectDatabaseError(() => attention(), "ORGANIZATION_SCOPE_DENIED");
  await expectDatabaseError(() => db.query("select * from private.operational_follow_ups"), "permission denied");

  await db.exec("reset role");
  await db.query("update public.organization_memberships set status='revoked' where id=$1", [temporaryMembership]);
  await actor(admin);
  const after = (await get("work_order", workOrderId)).rows[0].result;
  assert(after.revision===1 && after.assigneeMembershipId===null && after.assignmentEnded && after.dueOn==="2025-01-15",
    "A revoked assignee did not fall back to visible unassigned work with its follow-up date.");
  const unassigned = (await attention()).items.find((item) => item.kind==="work_order" && item.resourceId===workOrderId);
  assert(unassigned?.requestId && unassigned.assigneeLabel===null && unassigned.dueOn==="2025-01-15" && unassigned.overdue,
    "The attention feed lost the exact work order, deadline, or unassigned state after revocation.");
  await expectDatabaseError(() => record("work_order", workOrderId, 1, randomUUID(), temporaryMembership, "vendor"), "FOLLOW_UP_ASSIGNEE_UNAVAILABLE");
  await db.exec("reset role");
  const counts = (await db.query(`select
    (select count(*)::int from audit.audit_events where correlation_id=$1) as audits,
    (select count(*)::int from private.outbox_events where correlation_id=$1) as events`, [operation])).rows[0];
  assert(counts.audits===1 && counts.events===1, "Revision replay created duplicate audit or outbox effects.");
  const inquiry = (await db.query(`select i.id, i.unit_id, i.organization_id, m.id as membership_id, m.user_id
    from public.rental_inquiries i
    cross join lateral private.operational_follow_up_candidates(i.organization_id,i.property_id,array['lease.manage','property.manage']) c
    join public.organization_memberships m on m.id=c.membership_id
    where i.verified_at is not null and i.status='open' and m.role_code='org_owner'
    order by i.id limit 1`)).rows[0];
  assert(inquiry, "The prospect test needs a verified open inquiry.");
  await actor(inquiry.user_id);
  await db.query("select public.record_operational_follow_up($1,'inquiry',$2,0,$3,null,null,'resident')",
    [inquiry.organization_id, inquiry.id, randomUUID()]);
  const inquiryPage = await attention(inquiry.organization_id);
  assert(inquiryPage.items.some((item) => item.kind==="inquiry" && item.resourceId===inquiry.id &&
    item.unitId===inquiry.unit_id && item.waitingReason==="resident" && item.assigneeLabel===null && item.dueOn===null && !item.overdue),
  "The exact verified inquiry did not retain its unassigned, undated follow-up.");
  await db.exec("reset role");
  return { exactScope: true, revisionReplay: true, fallbackAfterRevoke: true, visibleAttention: true, verifiedProspect: true, undatedAttention: true };
}
