import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const sqlValue = (value) => {
  if (value === null) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "'" + (typeof value === "string" ? value : JSON.stringify(value)).replaceAll("'", "''") + "'";
};
const args = (...values) => values.map(sqlValue).join(",");
const userContext = (user) => `set role authenticated; set request.jwt.claim.sub=${sqlValue(user)}; set request.jwt.claim.aal='aal2';`;
const elapsed = (start) => Math.round(Number(process.hrtime.bigint() - start) / 1e6);
const partialManualOnly = process.argv.includes("--partial-manual");

function openSession(connect, database, user, isolation = "read committed") {
  const child = connect(database);
  let stdout = "", stderr = "", exited = false;
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  child.on("exit", () => { exited = true; });
  const session = {
    send(sql) { child.stdin.write(`${sql}\n`); },
    async until(pattern) {
      for (let poll = 0; poll < 320; poll += 1) {
        const match = stdout.match(pattern);
        if (match) return match;
        if (exited) break;
        await pause(25);
      }
      throw new Error(`Session did not report ${pattern}. Output: ${stdout.slice(-1200)} ${stderr.slice(-1200)}`);
    },
    get output() { return stdout; },
    close() { if (!exited) child.stdin.end("rollback;\n\\q\n"); },
  };
  session.send(`${userContext(user)} begin isolation level ${isolation}; set local statement_timeout='12s';
    select 'PID:' || pg_backend_pid() from (select count(*) from public.charges) snapshot;`);
  return session;
}

async function contend({ connect, psql, database, winner, contender, expected, isolation }) {
  const leading = openSession(connect, database, winner.user);
  const waiting = openSession(connect, database, contender.user, isolation);
  try {
    const [firstPid, secondPid] = await Promise.all([leading.until(/PID:(\d+)/), waiting.until(/PID:(\d+)/)]).then(
      (matches) => matches.map((match) => Number(match[1])),
    );
    leading.send(`select 'WINNER:' || (${winner.sql})::text;`);
    const winnerReceipt = JSON.parse((await leading.until(/WINNER:(\{[^\n]+\})\n/))[1]);
    const start = process.hrtime.bigint();
    waiting.send(`do $race$ begin perform set_config('crecy.fixture_result',(${contender.sql})::text,true);
      exception when others then perform set_config('crecy.fixture_result',sqlerrm,true); end $race$;
      select 'CONTENDER:' || current_setting('crecy.fixture_result');`);
    let lockWaitObserved = false;
    for (let poll = 0; poll < 70; poll += 1) {
      lockWaitObserved = psql(database, `select ${firstPid}=any(pg_blocking_pids(${secondPid}))`) === "t";
      if (lockWaitObserved || waiting.output.includes("CONTENDER:")) break;
      await pause(25);
    }
    assert.equal(lockWaitObserved, true, "The contender must wait behind the real transaction in PostgreSQL.");
    await pause(125);
    assert.equal(waiting.output.includes("CONTENDER:"), false, "The contender changed state before the charge lock released.");
    leading.send("commit; select 'WINNER_COMMITTED';");
    const outcome = (await waiting.until(/CONTENDER:([^\n]+)\n/))[1];
    const callLatencyMs = elapsed(start);
    if (expected !== null) assert.equal(outcome, expected);
    await leading.until(/WINNER_COMMITTED/);
    waiting.send("commit; select 'CONTENDER_COMMITTED';");
    await waiting.until(/CONTENDER_COMMITTED/);
    const summary = { winnerPaymentId: winnerReceipt.paymentId, lockWaitObserved };
    return expected === null
      ? { ...summary, winnerReceipt, contenderReceipt: JSON.parse(outcome), contenderElapsedMsIncluding125msHold: callLatencyMs }
      : { ...summary, contenderResult: outcome, contenderElapsedMsIncluding125msHold: callLatencyMs };
  } finally {
    leading.close();
    waiting.close();
  }
}

await withLocalPostgres(async ({ connect, psql, postgres }) => {
  const database = `crecy_w2_${randomUUID().replaceAll("-", "")}`;
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const [owner, resident1, resident2] = Array.from({ length: 3 }, randomUUID);
  const query = (sql, context = "") => psql(database, `${context}${sql}`);
  const rpc = (name, values, context) => JSON.parse(query(`select public.${name}(${args(...values)})`, context));
  const ownerContext = userContext(owner);
  const serviceContext = "set role service_role;";
  query(`insert into auth.users(id,email) values (${args(owner, "w2-race-owner@example.test")}),
    (${args(resident1, "w2-race-a@example.test")}),(${args(resident2, "w2-race-b@example.test")})`);
  const org = rpc("create_organization_as_actor", [owner, "W2 race fixture", "w2-race-fixture", "property_manager",
    "US", "en-US", "America/New_York", "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef",
    "w2-race-organization"], serviceContext);
  const [today, starts, ends] = query(`select d,(d-14),(d+120) from (select (now() at time zone 'America/New_York')::date d) x`).split("|");
  const entity = rpc("create_operating_entity_and_book", [org.organizationId, "W2 Fixture LLC", "W2 Fixture", "US",
    "company", "USD", "W2 Fixture Book", "w2-race-book"], ownerContext);
  const prop = rpc("create_property", [org.organizationId, entity.operatingEntityId, entity.accountingBookId,
    "US_NATIONAL", "W2 Fixture Property", "multifamily", "1 Test Avenue", null, "Richmond", "VA", "23220",
    "US", "America/New_York", "w2-race-property"], ownerContext);
  const amount = 185000;
  function seed(index, resident, secondPayer = null) {
    const unit = rpc("create_unit", [org.organizationId, prop.propertyId, null, `${index}01`, "Apartment", 2, 1, 850,
      `w2-race-unit-${index}`], ownerContext);
    const doc = randomUUID();
    query(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${args(doc, org.organizationId, prop.propertyId, unit.unitId, "signed_lease", "Synthetic signed lease", owner)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values(${args(randomUUID(), org.organizationId, doc, 1, "private-documents", `w2-race-${index}.pdf`, "application/pdf",
        100, "a".repeat(64), `w2-race-${index}.pdf`, owner, "clean")})`);
    const members = [{ firstName: "Fixture", lastName: `Resident ${index}`, primaryContact: true, financiallyResponsible: true }];
    if (secondPayer) members.push({ firstName: "Second", lastName: `Resident ${index}`, primaryContact: false, financiallyResponsible: true });
    const activated = rpc("activate_existing_lease", [org.organizationId, prop.propertyId, unit.unitId,
      { displayName: `W2 Race ${index}`, members },
      { source: "operator_supplied", startDate: starts, endDate: ends, rentAmountMinor: amount, currencyCode: "USD",
        rentFrequency: "monthly", signedDocumentId: doc }, 0, today, `w2-race-activation-${index}`], ownerContext);
    const { tenancyId, chargeScheduleId } = activated;
    const generated = JSON.parse(query(`select public.generate_recurring_charges(${sqlValue(today)},
      array[${sqlValue(chargeScheduleId)}::uuid],${sqlValue(`w2-race-charge-${index}`)})`, serviceContext));
    assert.equal(generated.generatedCount, 1);
    const charge = generated.chargeIds[0];
    query(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
      select case when hm.is_primary_contact then ${sqlValue(resident)}::uuid else ${sqlValue(secondPayer)}::uuid end,
        t.organization_id,'resident_person',hm.person_id,'active'
      from public.tenancies t join public.household_members hm on hm.household_id=t.household_id
      where t.id=${sqlValue(tenancyId)}`);
    rpc("transition_tenancy_closeout", [org.organizationId, tenancyId, "record_return", 0, today, true, randomUUID()], ownerContext);
    const allocation = [{ chargeId: charge, amountMinor: amount }];
    const checkout = (user, key) => ({ user, sql: `select public.prepare_resident_payment_session(${args(tenancyId, amount, "USD",
      allocation, "bank", "https://crecyliving.com/payments/new?payment=returned", key)})` });
    const receivedAt = new Date().toISOString();
    const manualPayment = (amountMinor, suffix = "") => {
      const key = `w2-race-manual-${index}${suffix}`;
      const selected = [{ chargeId: charge, amountMinor }];
      return { user: owner, key, sql: `select public.record_manual_payment(${args(org.organizationId, tenancyId, "check", amountMinor,
        "USD", receivedAt, "Synthetic payment after handback", doc, selected, `W2-${index}${suffix}`, key)})` };
    };
    return {
      charge, tenancyId, manualPayment,
      checkout: checkout(resident, `w2-race-checkout-${index}`),
      secondCheckout: secondPayer && checkout(secondPayer, `w2-race-second-checkout-${index}`),
      manual: manualPayment(amount),
    };
  }
  function inspect(fixture) {
    return JSON.parse(query(`select row_to_json(x)::text from (select
      (select status from public.tenancies where id=${sqlValue(fixture.tenancyId)}) as "episodeStatus",
      (select status from public.charges where id=${sqlValue(fixture.charge)}) as "chargeStatus",
      (select count(*)::int from public.payments where tenancy_id=${sqlValue(fixture.tenancyId)}) as "paymentRows",
      (select count(*)::int from public.payment_attempts a join public.payments p on p.id=a.payment_id
        where p.tenancy_id=${sqlValue(fixture.tenancyId)}) as "attemptRows",
      (select allocation_revision::int from public.charges where id=${sqlValue(fixture.charge)}) as "allocationRevision",
      (select coalesce(sum(amount_minor),0)::int from public.payment_allocations
        where charge_id=${sqlValue(fixture.charge)} and reversed_at is null) as "allocatedMinor",
      private.reserved_rent_minor(${args(org.organizationId, fixture.charge)})::int as "reservedMinor",
      (select count(*)::int from public.payments where tenancy_id=${sqlValue(fixture.tenancyId)}
        and journal_transaction_id is not null and receipt_document_id is not null) as "postedPaymentReceipts",
      (select coalesce(sum(je.debit_minor-je.credit_minor),0)::int from public.payments p
        join public.journal_entries je on je.journal_transaction_id=p.journal_transaction_id
        where p.tenancy_id=${sqlValue(fixture.tenancyId)}) as "paymentJournalNetMinor") x`));
  }
  if (partialManualOnly) {
    const fitting = seed(5, resident1);
    const overflowing = seed(6, resident2);
    const fittingFirst = fitting.manualPayment(70000, "-first");
    const fittingSecond = fitting.manualPayment(100000, "-second");
    const overflowingFirst = overflowing.manualPayment(80000, "-first");
    const overflowingSecond = overflowing.manualPayment(105001, "-overflow");
    const concurrent = await contend({ connect, psql, database, winner: fittingFirst, contender: fittingSecond, expected: null });
    const rejected = await contend({ connect, psql, database, winner: overflowingFirst, contender: overflowingSecond,
      expected: "CHARGE_OVERALLOCATED" });

    function readScopedPayment(fixture, paymentId) {
      return JSON.parse(query(`select jsonb_build_object('amountMinor',p.amount_minor,'receiptDocumentId',p.receipt_document_id,
        'validReceipt',exists(select 1 from public.documents d where d.id=p.receipt_document_id and d.organization_id=p.organization_id
          and d.tenancy_id=p.tenancy_id and d.property_id=${sqlValue(prop.propertyId)} and d.document_type='payment_receipt'),
        'activeAllocations',(select jsonb_agg(jsonb_build_array(a.charge_id,a.amount_minor) order by a.id)
          from public.payment_allocations a where a.payment_id=p.id and a.organization_id=p.organization_id and a.reversed_at is null),
        'journalEntries',(select jsonb_agg(jsonb_build_array(a.account_code,e.debit_minor,e.credit_minor,e.accounting_book_id,
          e.property_id,e.tenancy_id) order by a.account_code) from public.journal_entries e
          join public.ledger_accounts a on a.id=e.ledger_account_id and a.accounting_book_id=e.accounting_book_id
          where e.journal_transaction_id=j.id and e.organization_id=p.organization_id),
        'recordedAudits',(select count(*) from audit.audit_events a where a.organization_id=p.organization_id and a.resource_id=p.id
          and a.action_code='manual_payment.recorded'),
        'recordedEvents',(select count(*) from private.outbox_events e where e.organization_id=p.organization_id and e.aggregate_id=p.id
          and e.event_type='manual_payment.recorded'))
        from public.payments p join public.journal_transactions j on j.id=p.journal_transaction_id
          and j.organization_id=p.organization_id and j.accounting_book_id=p.accounting_book_id and j.source_id=p.id
          and j.transaction_type='manual_payment'
        where p.id=${sqlValue(paymentId)} and p.organization_id=${sqlValue(org.organizationId)} and p.tenancy_id=${sqlValue(fixture.tenancyId)};`));
    }
    function checkedReplay(fixture, command, receipt, amountMinor) {
      const before = readScopedPayment(fixture, receipt.paymentId);
      assert.deepEqual(JSON.parse(query(command.sql, userContext(command.user))), receipt);
      const dimension = [entity.accountingBookId, prop.propertyId, fixture.tenancyId];
      assert.deepEqual(before, { amountMinor, receiptDocumentId: receipt.receiptDocumentId, validReceipt: true,
        activeAllocations: [[fixture.charge, amountMinor]], recordedAudits: 1, recordedEvents: 1,
        journalEntries: [["1010", amountMinor, 0, ...dimension], ["1100", 0, amountMinor, ...dimension]] });
      assert.deepEqual(readScopedPayment(fixture, receipt.paymentId), before);
    }

    assert.notEqual(concurrent.winnerReceipt.paymentId, concurrent.contenderReceipt.paymentId);
    assert.notEqual(concurrent.winnerReceipt.receiptDocumentId, concurrent.contenderReceipt.receiptDocumentId);
    checkedReplay(fitting, fittingFirst, concurrent.winnerReceipt, 70000);
    checkedReplay(fitting, fittingSecond, concurrent.contenderReceipt, 100000);
    const survivingReceipt = JSON.parse(query(overflowingFirst.sql, ownerContext));
    assert.equal(survivingReceipt.paymentId, rejected.winnerPaymentId);
    checkedReplay(overflowing, overflowingFirst, survivingReceipt, 80000);
    assert.equal(query(`select (select count(*) from private.idempotency_records where organization_id=${sqlValue(org.organizationId)}
      and route='RecordManualPayment' and idempotency_key=${sqlValue(overflowingSecond.key)}) +
      (select count(*) from public.journal_transactions where organization_id=${sqlValue(org.organizationId)}
        and idempotency_key=${sqlValue(`manual-payment:${overflowingSecond.key}`)});`), "0");

    const fittingState = inspect(fitting);
    const overflowingState = inspect(overflowing);
    assert.deepEqual(fittingState, { episodeStatus: "closed", chargeStatus: "partially_paid", paymentRows: 2, attemptRows: 0,
      allocationRevision: 0, allocatedMinor: 170000, reservedMinor: 0, postedPaymentReceipts: 2, paymentJournalNetMinor: 0 });
    assert.deepEqual(overflowingState, { ...fittingState, paymentRows: 1, allocatedMinor: 80000, postedPaymentReceipts: 1 });
    assert.equal(query(`select count(*) from public.provider_connections where organization_id=${sqlValue(org.organizationId)};`), "0");
    console.log(JSON.stringify({ postgres, migrations, chargeAmountMinor: amount, currencyCode: "USD", providerCalls: 0,
      recordedWithinCapacity: { ...fittingState, lockWaitObserved: concurrent.lockWaitObserved, chargeRemainingMinor: amount - fittingState.allocatedMinor },
      oneCentOverflow: { ...overflowingState, lockWaitObserved: rejected.lockWaitObserved, requestedMinor: 105001,
        chargeRemainingMinor: amount - overflowingState.allocatedMinor, error: rejected.contenderResult },
      distinctScopedReceipts: 3, exactReplays: 3, balancedScopedJournals: 3 }));
    return;
  }

  query(`insert into public.provider_connections(organization_id,operating_entity_id,provider_code,provider_account_id,
    account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities,charges_enabled)
    values(${args(org.organizationId, entity.operatingEntityId, "stripe", "acct_W2NativeRace", "standard", "full",
      "connected_account", "stripe", "enabled", { us_bank_account_ach_payments: "active" }, true)})`);
  const prepareFirst = seed(1, resident1);
  const manualFirst = seed(2, resident2);
  const staleSnapshot = seed(3, resident1);
  const multiplePayers = seed(4, resident1, resident2);
  const prepared = await contend({ connect, psql, database, winner: prepareFirst.checkout, contender: prepareFirst.manual,
    expected: "PAYMENT_RESERVATION_CONFLICT" });
  const recorded = await contend({ connect, psql, database, winner: manualFirst.manual, contender: manualFirst.checkout,
    expected: "CHARGE_NOT_AVAILABLE" });
  const fenced = await contend({ connect, psql, database, winner: staleSnapshot.checkout, contender: staleSnapshot.manual,
    expected: "could not serialize access due to concurrent update", isolation: "repeatable read" });
  const payer = await contend({ connect, psql, database, winner: multiplePayers.checkout, contender: multiplePayers.secondCheckout,
    expected: "ALLOCATION_EXCEEDS_AVAILABLE" });
  const payerReplay = JSON.parse(query(multiplePayers.checkout.sql, userContext(resident1)));
  assert.equal(payerReplay.paymentId, payer.winnerPaymentId);
  const checkoutState = inspect(prepareFirst);
  const manualState = inspect(manualFirst);
  const staleSnapshotState = inspect(staleSnapshot);
  assert.deepEqual(checkoutState, { episodeStatus: "closed", chargeStatus: "open", paymentRows: 1, attemptRows: 1, allocationRevision: 1,
    allocatedMinor: 0, reservedMinor: amount, postedPaymentReceipts: 0, paymentJournalNetMinor: 0 });
  assert.deepEqual(manualState, { episodeStatus: "closed", chargeStatus: "paid", paymentRows: 1, attemptRows: 0, allocationRevision: 0,
    allocatedMinor: amount, reservedMinor: 0, postedPaymentReceipts: 1, paymentJournalNetMinor: 0 });
  assert.deepEqual(staleSnapshotState, checkoutState);
  const payerState = inspect(multiplePayers);
  assert.deepEqual(payerState, checkoutState);
  assert.equal(query(`select bool_or(has_function_privilege(r,
    'private.lock_charge_allocation_preflight(uuid,uuid,uuid,uuid,character,jsonb,boolean)','execute'))
    from unnest(array['anon','authenticated','service_role']) r`), "f");
  console.log(JSON.stringify({ postgres, migrations, independentSessions: 2, observedScheduleCount: 4,
    chargeAmountMinor: amount, currencyCode: "USD", providerCalls: 0,
    checkoutWins: { ...prepared, ...checkoutState }, manualWins: { ...recorded, ...manualState },
    repeatableReadCheckoutWins: { ...fenced, ...staleSnapshotState },
    twoResponsiblePayers: { ...payer, ...payerState, idempotentReplay: true } }));
});
