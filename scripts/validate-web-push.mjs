// Web Push: devices register through a command, categorized email jobs gain a push twin that carries no
// credentials, the claim applies push preferences, and only the browsers' push services are ever targeted.
export async function validateWebPush(db, { assert, expectDatabaseError, organizationId }) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'`);
  const asWorker = () => db.exec("reset role; set role service_role; set request.jwt.claim.sub=''");
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const refuse = async (thunk, message) => {
    await db.exec("savepoint web_push_refusal");
    try { await expectDatabaseError(thunk, message); } finally {
      await db.exec("rollback to savepoint web_push_refusal; release savepoint web_push_refusal");
    }
  };
  const alex = "75000000-0000-4000-8000-000000000001";
  const blair = "75000000-0000-4000-8000-000000000002";
  const quiet = "75000000-0000-4000-8000-000000000003";
  const p256dh = "B" + "a".repeat(86);
  const auth = "c".repeat(22);
  const fcm = (n) => `https://fcm.googleapis.com/fcm/send/device-${n}`;
  const register = (endpoint, key, origin = "https://crecyliving.com", keys = [p256dh, auth]) => result(
    "select public.register_push_subscription($1,$2,$3,$4,'Phone',$5) as result", [endpoint, keys[0], keys[1], origin, key]);
  const count = async (sql, params = []) => Number((await db.query(sql, params)).rows[0].n);
  const queueEmail = (user, template, key, payload) => db.query(
    `insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
     values ($1,$2,'en-US','email',$3,$4::jsonb,$5)`, [organizationId, template, user, JSON.stringify(payload), key]);

  await db.exec("reset role; begin");
  try {
    for (const user of [alex, blair, quiet]) await db.query("insert into auth.users(id) values ($1)", [user]);

    // Registering: only push-service addresses, well-formed keys, an https or local origin.
    await db.exec("reset role; set role anon");
    await refuse(() => register(fcm(1), "push-anon-000001"), "permission denied");
    await as(alex);
    await refuse(() => register("https://attacker.example/collect", "push-ssrf-000001"), "PUSH_ENDPOINT_NOT_ALLOWED");
    await refuse(() => register("https://fcm.googleapis.com.attacker.example/x", "push-ssrf-000002"), "PUSH_ENDPOINT_NOT_ALLOWED");
    await refuse(() => register("http://fcm.googleapis.com/fcm/send/x", "push-ssrf-000003"), "PUSH_ENDPOINT_NOT_ALLOWED");
    await refuse(() => register(fcm(1), "push-keys-000001", "https://crecyliving.com", ["short", auth]), "PUSH_KEYS_INVALID");
    await refuse(() => register(fcm(1), "push-origin-00001", "javascript:alert(1)"), "PUSH_ORIGIN_INVALID");
    const first = await register(fcm(1), "push-register-0001");
    const replay = await register(fcm(1), "push-register-0001");
    assert(first.activeDevices === 1 && replay.idempotentReplay === true && replay.subscriptionId === first.subscriptionId,
      "A device could not be registered for push.");
    await refuse(() => register(fcm(2), "push-register-0001"), "IDEMPOTENCY_CONFLICT");
    assert((await result("select public.get_my_push_devices() as result")).activeDevices === 1, "The device count is wrong.");
    await refuse(() => result("select public.list_push_targets(array[$1]::uuid[]) as result", [alex]), "permission denied");

    // A categorized email gains a push twin without credentials; access mail and people without push do not.
    await db.exec("reset role");
    await queueEmail(alex, "maintenance_request_update", "mr-update-alex-1",
      { requestId: "76000000-0000-4000-8000-000000000001", secureLinkToken: "secret-value", verificationCode: "123456", title: "Leak" });
    await queueEmail(alex, "maintenance_request_update", "mr-update-alex-1-dup", { requestId: "76000000-0000-4000-8000-000000000001" });
    await queueEmail(alex, "staff_invitation", "invite-alex-1", { invitationToken: "x" });
    await queueEmail(blair, "maintenance_request_update", "mr-update-blair-1", { requestId: "76000000-0000-4000-8000-000000000002" });
    const twin = (await db.query("select payload from private.notification_jobs where channel='push' and idempotency_key='mr-update-alex-1'")).rows[0];
    assert(twin && twin.payload.requestId && twin.payload.title === "Leak"
      && !("secureLinkToken" in twin.payload) && !("verificationCode" in twin.payload),
      "The push twin is missing or still carries a credential.");
    assert(await count("select count(*) as n from private.notification_jobs where channel='push' and recipient_user_id=$1", [alex]) === 2,
      "Access mail was pushed, or a categorized email was not.");
    assert(await count("select count(*) as n from private.notification_jobs where channel='push' and recipient_user_id=$1", [blair]) === 0,
      "Someone without push on any device got a push job.");
    await db.query(`insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
      values ($1,'maintenance_request_update','en-US','email',$2,'{}'::jsonb,'mr-update-alex-1') on conflict do nothing`, [organizationId, alex]);
    assert(await count("select count(*) as n from private.notification_jobs where channel='push' and idempotency_key='mr-update-alex-1'") === 1,
      "One email produced two pushes.");

    // The claim applies the person's push preference for that category.
    await db.query("insert into public.notification_preferences(user_id,category,channel,enabled) values ($1,'maintenance','push',false)", [alex]);
    await asWorker();
    const claim = await result("select public.claim_notification_jobs_v2('push',50,'push-run-000001') as result");
    assert(claim.claimed === 0 && claim.suppressed === 2, "A push the person turned off for this category was claimed.");
    await db.exec("reset role");
    await db.query("delete from public.notification_preferences where user_id=$1", [alex]);
    await queueEmail(alex, "payment_receipt", "receipt-alex-1", { documentId: "76000000-0000-4000-8000-000000000003" });
    await asWorker();
    const claimed = await result("select public.claim_notification_jobs_v2('push',50,'push-run-000002') as result");
    assert(claimed.claimed === 1 && claimed.jobs[0].recipientUserId === alex && claimed.jobs[0].category === "payments",
      "A push job was not claimable by the worker.");
    const targets = await result("select public.list_push_targets(array[$1,$2]::uuid[]) as result", [alex, blair]);
    assert(targets.length === 1 && targets[0].endpoint === fcm(1) && targets[0].origin === "https://crecyliving.com",
      "The worker could not see the device to push to.");

    // A shared device belongs to whoever turned push on last; someone else cannot remove your device.
    await as(blair);
    const moved = await register(fcm(1), "push-register-blair-1", "https://app.crecyos.com");
    assert(moved.subscriptionId === first.subscriptionId, "A shared device was registered twice.");
    await as(alex);
    assert((await result("select public.get_my_push_devices() as result")).activeDevices === 0, "The old owner still has the device.");
    assert((await result("select public.get_my_push_devices($1) as result", [fcm(1)])).thisDevice === false,
      "The previous person was told push is still on for a device someone else took over.");
    await as(blair);
    assert((await result("select public.get_my_push_devices($1) as result", [fcm(1)])).thisDevice === true, "The new owner does not see the device as on.");
    await as(alex);
    await as(alex);
    const notMine = await result("select public.remove_push_subscription($1,null,'removed') as result", [fcm(1)]);
    assert(notMine.removed === false, "Someone removed another person's device.");
    await refuse(() => result("select public.remove_push_subscription(null,null,'removed') as result"), "PUSH_SUBSCRIPTION_REQUIRED");
    await refuse(() => result("select public.remove_push_subscription($1,null,'gone') as result", [fcm(1)]), "PUSH_REMOVAL_REASON_INVALID");
    await as(blair);
    const signedOut = await result("select public.remove_push_subscription(null,$1,'signed_out') as result", [first.subscriptionId]);
    assert(signedOut.removed === true && signedOut.activeDevices === 0, "Signing out did not remove the device.");

    // The push service's answers retire dead devices.
    await as(quiet);
    const dying = await register(fcm(3), "push-register-quiet-1");
    const gone = await register(fcm(4), "push-register-quiet-2");
    await asWorker();
    await db.query("select public.record_push_result($1,'gone')", [gone.subscriptionId]);
    for (let i = 0; i < 4; i += 1) await db.query("select public.record_push_result($1,'failed')", [dying.subscriptionId]);
    await db.query("select public.record_push_result($1,'delivered')", [dying.subscriptionId]);
    for (let i = 0; i < 4; i += 1) await db.query("select public.record_push_result($1,'failed')", [dying.subscriptionId]);
    assert((await result("select public.list_push_targets(array[$1]::uuid[]) as result", [quiet])).length === 1,
      "A device was retired before five failures in a row.");
    await db.query("select public.record_push_result($1,'failed')", [dying.subscriptionId]);
    assert((await result("select public.list_push_targets(array[$1]::uuid[]) as result", [quiet])).length === 0,
      "A gone or failing device was still targeted.");

    // Ten devices at most.
    await as(quiet);
    for (let i = 0; i < 12; i += 1) await register(fcm(100 + i), `push-register-many-${String(i).padStart(3, "0")}`);
    assert((await result("select public.get_my_push_devices() as result")).activeDevices === 10, "More than ten devices stayed active.");
    await db.exec("reset role");
    assert(await count("select count(*) as n from audit.audit_events where action_code='push_subscription.registered' and actor_user_id=$1", [quiet]) === 14,
      "Each registration must write one audit row.");
  } finally {
    await db.exec("rollback; reset role");
  }
  return { credentialsNeverCopied: true, preferencesApply: true, onlyPushServices: true, signOutRemovesDevice: true };
}
