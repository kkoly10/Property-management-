// Text messages and channel defaults: a number is proven with a code the browser cannot choose, consent
// and STOP gate every text, texts and pushes go out only for boxes the person checked, and automatic
// preference changes invalidate an open preferences page.
export async function validateTextMessages(db, { assert, expectDatabaseError, organizationId }) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'`);
  const asServer = () => db.exec("reset role; set role service_role; set request.jwt.claim.sub=''");
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const refuse = async (thunk, message) => {
    await db.exec("savepoint text_refusal");
    try { await expectDatabaseError(thunk, message); } finally {
      await db.exec("rollback to savepoint text_refusal; release savepoint text_refusal");
    }
  };
  const rio = "77000000-0000-4000-8000-000000000001";
  const sky = "77000000-0000-4000-8000-000000000002";
  const lou = "77000000-0000-4000-8000-000000000003";
  const phone = "+15125550142";
  const consent = "sms-consent-2026-12-19";
  const start = (user, number, code) => result("select public.start_phone_verification($1,$2,$3) as result", [user, number, code]);
  const confirm = (code, key) => result("select public.confirm_phone_verification($1,$2,$3) as result", [code, consent, key]);
  const count = async (sql, params = []) => Number((await db.query(sql, params)).rows[0].n);
  const jobs = (user, channel) => count("select count(*) as n from private.notification_jobs where recipient_user_id=$1 and channel=$2", [user, channel]);
  const queueEmail = (user, template, key) => db.query(
    `insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
     values ($1,$2,'en-US','email',$3,$4::jsonb,$5)`, [organizationId, template, user, JSON.stringify({ title: "Leak", resetToken: "x" }), key]);
  const version = async (user) => Number((await db.query("select preferences_version as v from public.profiles where user_id=$1", [user])).rows[0].v);

  await db.exec("reset role; begin");
  try {
    for (const user of [rio, sky, lou]) await db.query("insert into auth.users(id) values ($1)", [user]);

    // Only the server can start a verification, and only for US, Canadian or Mexican mobile numbers.
    await as(rio);
    await refuse(() => start(rio, phone, "123456"), "permission denied");
    await asServer();
    await refuse(() => start(rio, "+447911123456", "123456"), "PHONE_INVALID");
    await refuse(() => start(rio, "+1512555014", "123456"), "PHONE_INVALID");
    await refuse(() => start(rio, "+15121550142", "123456"), "PHONE_INVALID");
    await refuse(() => start(rio, phone, "12345"), "VERIFICATION_CODE_INVALID");
    const first = await start(rio, phone, "111111");
    assert(first.verificationId, "A verification could not be started.");
    await db.exec("reset role");
    const stored = (await db.query("select code_hash from private.phone_verifications where id=$1", [first.verificationId])).rows[0];
    assert(stored.code_hash.length === 64 && !stored.code_hash.includes("111111"), "The code was stored in a readable form.");

    // A wrong code costs an attempt and is kept even though nothing raised; the right one verifies.
    await as(rio);
    await refuse(() => result("select public.confirm_phone_verification('111111','yes','confirm-bad-consent') as result"), "SMS_CONSENT_REQUIRED");
    const wrong = await confirm("999999", "confirm-wrong-0001");
    assert(wrong.verified === false && wrong.attemptsLeft === 4, "A wrong code was not counted.");
    const status = await result("select public.get_my_sms_status() as result");
    assert(status.verified === false && status.pendingLast4 === "0142", "The pending code was not reported.");
    const right = await confirm("111111", "confirm-right-0001");
    const replay = await confirm("111111", "confirm-right-0001");
    assert(right.verified === true && right.phoneLast4 === "0142" && replay.idempotentReplay === true, "The right code did not verify.");
    await refuse(() => confirm("111111", "confirm-again-0001"), "PHONE_VERIFICATION_NOT_FOUND");
    const verified = await result("select public.get_my_sms_status() as result");
    assert(verified.verified && verified.phoneLast4 === "0142" && !verified.optedOut && verified.pendingLast4 === null,
      "The verified number is not reported.");

    // Five wrong answers lock a code; a new code supersedes the old one; the rate limit holds.
    await asServer();
    await start(sky, "+15125550199", "222222");
    await as(sky);
    for (let i = 0; i < 5; i += 1) await confirm("000000", `confirm-lock-${i}-000`);
    await refuse(() => confirm("222222", "confirm-lock-right"), "PHONE_VERIFICATION_LOCKED");
    await asServer();
    for (let i = 0; i < 4; i += 1) await start(sky, "+15125550199", "33333" + i);
    await refuse(() => start(sky, "+15125550199", "444444"), "PHONE_VERIFICATION_RATE_LIMITED");
    await as(sky);
    assert((await confirm("333330", "confirm-superseded")).verified === false, "A superseded code still verified.");
    assert((await confirm("333333", "confirm-latest-0001")).verified === true, "The newest code did not verify.");

    // Texts go only for checked SMS boxes, never with credentials, and stop at STOP.
    await db.exec("reset role");
    await queueEmail(rio, "maintenance_request_update", "text-mr-1");
    assert(await jobs(rio, "sms") === 0, "A text was queued for a category the person never checked.");
    await db.query("insert into public.notification_preferences(user_id,category,channel,enabled) values ($1,'maintenance','sms',true)", [rio]);
    await queueEmail(rio, "maintenance_request_update", "text-mr-2");
    await queueEmail(rio, "staff_invitation", "text-invite-1");
    await queueEmail(rio, "payment_receipt", "text-receipt-1");
    assert(await jobs(rio, "sms") === 1, "Texts went beyond the checked category, or access mail was texted.");
    const text = (await db.query("select payload from private.notification_jobs where channel='sms' and recipient_user_id=$1", [rio])).rows[0];
    assert(!("resetToken" in text.payload) && text.payload.title === "Leak", "A text job carried a credential.");
    await asServer();
    let targets = await result("select public.list_sms_targets(array[$1,$2,$3]::uuid[]) as result", [rio, sky, lou]);
    assert(targets.length === 2 && targets.some((t) => t.userId === rio && t.phone === phone), "The worker cannot see who to text.");
    assert((await result("select public.record_sms_keyword($1,'STOP') as result", [phone])).profiles === 1, "STOP was not recorded.");
    targets = await result("select public.list_sms_targets(array[$1]::uuid[]) as result", [rio]);
    assert(targets.length === 0, "Someone who replied STOP is still texted.");
    await db.exec("reset role");
    await queueEmail(rio, "maintenance_request_update", "text-mr-3");
    assert(await jobs(rio, "sms") === 1, "A text was queued after STOP.");
    await asServer();
    await db.query("select public.record_sms_keyword($1,'START')", [phone]);
    assert((await result("select public.list_sms_targets(array[$1]::uuid[]) as result", [rio])).length === 1, "START did not resume texts.");
    await refuse(() => result("select public.record_sms_keyword($1,'HELLO') as result", [phone]), "SMS_KEYWORD_INVALID");
    await as(rio);
    await refuse(() => result("select public.list_sms_targets(array[$1]::uuid[]) as result", [rio]), "permission denied");
    await refuse(() => result("select public.record_sms_keyword($1,'STOP') as result", [phone]), "permission denied");

    // Removing the number withdraws consent, unchecks text boxes and invalidates an open page.
    const before = await version(rio);
    assert((await result("select public.remove_my_phone() as result")).removed === true, "The number was not removed.");
    await db.exec("reset role");
    assert(await version(rio) === before + 1, "Removing the number did not invalidate an open preferences page.");
    assert(await count("select count(*) as n from public.notification_preferences where user_id=$1 and channel='sms' and enabled", [rio]) === 0,
      "Text boxes stayed checked after the number was removed.");
    const cleared = (await db.query("select primary_phone_e164,phone_verified_at,sms_consented_at from public.profiles where user_id=$1", [rio])).rows[0];
    assert(!cleared.primary_phone_e164 && !cleared.phone_verified_at && !cleared.sms_consented_at, "Consent survived removing the number.");

    // Push: turning a device on checks every Push box when none was checked, and a box unchecked later wins.
    const lou0 = await version(lou);
    await as(lou);
    await result("select public.register_push_subscription($1,$2,$3,'https://crecyliving.com','Phone','text-push-reg-1') as result",
      ["https://fcm.googleapis.com/fcm/send/lou-1", "B" + "a".repeat(86), "c".repeat(22)]);
    await db.exec("reset role");
    assert(await count("select count(*) as n from public.notification_preferences where user_id=$1 and channel='push' and enabled", [lou]) === 5,
      "Turning push on did not check the Push boxes.");
    assert(await version(lou) === lou0 + 1, "Checking the Push boxes did not invalidate an open preferences page.");
    await db.query("update public.notification_preferences set enabled=false where user_id=$1 and channel='push' and category='maintenance'", [lou]);
    await queueEmail(lou, "maintenance_request_update", "push-mr-lou");
    await queueEmail(lou, "payment_receipt", "push-receipt-lou");
    assert(await jobs(lou, "push") === 1, "A push went out for an unchecked category, or not for a checked one.");
    await as(lou);
    await result("select public.register_push_subscription($1,$2,$3,'https://crecyliving.com','Laptop','text-push-reg-2') as result",
      ["https://fcm.googleapis.com/fcm/send/lou-2", "B" + "a".repeat(86), "c".repeat(22)]);
    await db.exec("reset role");
    assert(await count("select count(*) as n from public.notification_preferences where user_id=$1 and channel='push' and enabled", [lou]) === 4,
      "A second device overrode the categories the person chose.");

    await db.exec("reset role; set role anon");
    await refuse(() => confirm("111111", "confirm-anon-0001"), "permission denied");
  } finally {
    await db.exec("rollback; reset role");
  }
  return { serverMintedCodes: true, consentAndStopGateTexts: true, checkedBoxesOnly: true, pushDefaultsOn: true };
}
