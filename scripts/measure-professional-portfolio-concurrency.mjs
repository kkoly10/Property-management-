import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

function runSession(connect, name, statements, statementTimeout = "30s") {
  const child = connect();
  let output = "";
  let errors = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { errors += chunk; });
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => {
      if (code === 0) resolve(output.trim().split("\n"));
      else reject(new Error(`${name} exited with code ${code}: ${errors.trim()}`));
    });
  });
  child.stdin.on("error", () => {}); // The exit result carries psql's diagnostic.
  child.stdin.write(`set application_name='${name}'; set statement_timeout='${statementTimeout}';\n${statements}\n`);
  return { done, finish(statement = "") { if (!child.stdin.writableEnded) child.stdin.end(`${statement}\n`); } };
}

function summarize(values) {
  const sorted = values.toSorted((left, right) => left - right);
  const percentile = fraction => sorted[Math.ceil(sorted.length * fraction) - 1];
  return { samples: sorted.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

function summarizePhases(whileRentBlocked, afterLockRelease) {
  return { ...summarize([...whileRentBlocked, ...afterLockRelease]),
    whileRentBlocked: summarize(whileRentBlocked), afterLockRelease: summarize(afterLockRelease) };
}

/** @template ConnectedRead
 * @param {{ connect: () => ReturnType<import("node:child_process").spawn>, execute: (sql: string) => string,
 *   asUser: (actor: string, sql: string) => string, admin: string, manager: string, organization: string,
 *   book: string, property: string, owner: string, fixtureDate: string, periodEnd: string, schedules: string[],
 *   chargeBatchLimit: number, unitCount: number, unitsPerProperty: number, pageSize: number, rentMinor: number,
 *   competing?: {organization: string, book: string, property: string, owner: string, fixtureDate: string,
 *     periodEnd: string, unitsPerProperty: number, rentMinor: number, schedules: string[], admin: string, manager: string},
 *   measureConnected?: (phase: "whileRentBlocked" | "afterLockRelease") => Promise<ConnectedRead> }} options
 */
export async function measureConcurrentPortfolioWork({ connect, execute, asUser, admin, manager, organization, book,
  property, owner, fixtureDate, periodEnd, schedules, chargeBatchLimit, unitCount, unitsPerProperty, pageSize,
  rentMinor, competing, measureConnected }) {
  const nextPeriod = `((${fixtureDate}::date + interval '1 month')::date)`;
  function scopedReads(scope) {
    const { organization, book, property, owner, fixtureDate, periodEnd, unitsPerProperty } = scope;
    const staffQueue = `public.get_operator_maintenance_page(${organization},'open',null,${pageSize})`;
    const staffStatement = `public.get_owner_statement_draft(${organization},${book},${owner},${property},${fixtureDate},${periodEnd})`;
    // Compare the authorized page to rows in the assigned property's base records.
    const expectedQueueIds = execute(`select jsonb_agg(id order by created_at desc,id desc) from (
      select id,created_at from public.maintenance_requests
      where organization_id=${organization} and property_id=${property} and status not in ('closed','canceled')
      order by created_at desc,id desc limit ${pageSize}) first_page;`);
    assert.equal(JSON.parse(expectedQueueIds).length, Math.min(unitsPerProperty, pageSize));
    const queueScope = `payload#>>'{summary,open}'='${unitsPerProperty}' and
      (select jsonb_agg(item->'maintenanceRequestId' order by position)
        from jsonb_array_elements(payload->'items') with ordinality as page(item,position))='${expectedQueueIds}'::jsonb`;
    const statementScope = `(payload->>'incomeMinor')::bigint>0 and payload->>'organizationId'=${organization}
      and payload->>'accountingBookId'=${book} and payload->>'ownerEntityId'=${owner} and payload->>'propertyId'=${property}
      and payload->>'periodStart'=${fixtureDate} and payload->>'periodEnd'=${periodEnd}`;
    return { staffQueue, staffStatement, queueScope, statementScope, admin: scope.admin, manager: scope.manager };
  }
  const primaryReads = scopedReads({ organization, book, property, owner, fixtureDate, periodEnd, unitsPerProperty, admin, manager });
  const competingReads = competing && scopedReads(competing);
  if (competing) {
    assert.notEqual(organization, competing.organization);
    assert.equal(competing.fixtureDate, fixtureDate);
    assert.equal(competing.schedules.some(id => schedules.includes(id)), false);
    assert.ok(competing.schedules.length > 0 && competing.schedules.length <= chargeBatchLimit);
  }
  const held = runSession(connect, "portfolio_schedule_holder", `begin;
    select id from public.charge_schedules where id=${schedules[0]} for update;`);

  async function waitForState(query) {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (execute(query) === "t") return;
      await delay(25);
    }
    throw new Error("Timed out waiting for disposable portfolio lock state.");
  }

  function measureRead(name, actor, expression, check) {
    const query = `with started as materialized (select clock_timestamp() started),
      measured as materialized (select ${expression} payload from started)
      select jsonb_build_object('ms',round(extract(epoch from clock_timestamp()-started.started)*1000,2),
        'valid',(${check})) from started cross join measured;`;
    const session = runSession(connect, name, `set role authenticated; set request.jwt.claim.sub='${actor}';
      set request.jwt.claim.aal='aal2'; ${query.repeat(12)}`);
    session.finish();
    return session.done.then(lines => lines.map(line => {
      const read = JSON.parse(line);
      assert.equal(read.valid, true, `${name} returned an invalid result under load.`);
      return read.ms;
    }));
  }

  function measureStaff(prefix, { manager, admin, staffQueue, queueScope, staffStatement, statementScope }) {
    return Promise.all([
      measureRead(`${prefix}_scoped_staff`, manager, staffQueue, queueScope),
      measureRead(`${prefix}_book_staff`, admin, staffStatement, statementScope),
    ]);
  }

  function verifySecondCycle(scope, expectedCount) {
    const readback = JSON.parse(execute(`select jsonb_build_object(
      'charges',count(*),'amountMinor',coalesce(sum(c.amount_minor),0),
      'scopedBalancedJournals',count(j.id) filter (where j.source_type='charge' and j.source_id=c.id
        and j.transaction_type='rent_charge' and j.effective_date=c.due_date
        and (select count(*)=2 and sum(e.debit_minor)=c.amount_minor and sum(e.credit_minor)=c.amount_minor
          from public.journal_entries e where e.journal_transaction_id=j.id
          and e.organization_id=c.organization_id and e.accounting_book_id=c.accounting_book_id)))
      from public.charges c left join public.journal_transactions j on j.id=c.journal_transaction_id
        and j.organization_id=c.organization_id and j.accounting_book_id=c.accounting_book_id
      where c.organization_id=${scope.organization} and c.charge_type='rent'
        and c.due_date>=${nextPeriod} and c.due_date<${nextPeriod}+interval '1 month';`));
    assert.deepEqual(readback, { charges: expectedCount, amountMinor: expectedCount ? scope.rentMinor : 0,
      scopedBalancedJournals: expectedCount });
    return readback;
  }

  let worker;
  let competingWorker;
  let result;
  let connected;
  try {
    await Promise.race([
      waitForState("select exists(select 1 from pg_stat_activity where application_name='portfolio_schedule_holder' and state='idle in transaction');"),
      held.done.then(() => assert.fail("The schedule holder exited before opening the transaction.")),
    ]);
    // Charge generation deduplicates globally by worker run ID. The benchmark sizes share one database.
    const commands = [];
    for (let offset = 0; offset < schedules.length; offset += chargeBatchLimit) {
      const batch = schedules.slice(offset, offset + chargeBatchLimit);
      commands.push(`select public.generate_recurring_charges(${nextPeriod},array[${batch.join(",")}]::uuid[],
        concat('benchmark-concurrent-rent-',${organization}::uuid,'-${offset}'))->>'generatedCount';`);
    }
    const workerStarted = performance.now();
    let workerFinished;
    worker = runSession(connect, "portfolio_rent_worker", `set role service_role; ${commands.join("\n")}`,
      measureConnected ? "90s" : "30s");
    const workerCompletion = worker.done.then(counts => {
      workerFinished = performance.now();
      return counts;
    });
    workerCompletion.catch(() => {}); // The phase wait reports the session failure and closes the holder.
    worker.finish();
    const blocked = `select exists(select 1 from pg_stat_activity worker join pg_stat_activity holder
      on holder.pid=any(pg_blocking_pids(worker.pid)) where worker.application_name='portfolio_rent_worker'
      and holder.application_name='portfolio_schedule_holder' and worker.wait_event_type='Lock');`;
    await Promise.race([waitForState(blocked), worker.done.then(() => assert.fail("Worker bypassed the held schedule."))]);
    const waitStarted = performance.now();
    const waiting = measureStaff("portfolio", primaryReads);
    const connectedWaiting = measureConnected?.("whileRentBlocked");
    connectedWaiting?.catch(() => {}); // Await below without delaying the staff or rent sessions.
    let otherWorkspace;
    let waitingReads;
    if (competing) {
      competingWorker = runSession(connect, "competing_portfolio_rent_worker", `set role service_role;
        select public.generate_recurring_charges(${nextPeriod},array[${competing.schedules.join(",")}]::uuid[],
          concat('benchmark-competing-rent-',${competing.organization}::uuid))->>'generatedCount';`);
      competingWorker.finish();
      const [primarySamples, competingSamples, competingCounts] = await Promise.all([
        waiting, measureStaff("competing_portfolio", competingReads), competingWorker.done,
      ]);
      waitingReads = primarySamples;
      const competingCount = Number(competingCounts[0]);
      assert.equal(competingCount, competing.schedules.length);
      const secondCycle = verifySecondCycle(competing, competingCount);
      verifySecondCycle({ organization, rentMinor }, 0);
      for (const [actor, foreign] of [[primaryReads, competingReads], [competingReads, primaryReads]]) {
        assert.throws(() => asUser(actor.manager, `select ${foreign.staffQueue};`), /ORGANIZATION_SCOPE_DENIED/);
        assert.throws(() => asUser(actor.admin, `select ${foreign.staffStatement};`), /OWNER_STATEMENT_SCOPE_DENIED/);
      }
      otherWorkspace = { secondCycle, crossWorkspaceQueueAndStatementDeniedInBothDirections: true,
        scopedQueue: summarize(competingSamples[0]), ownerStatementDraft: summarize(competingSamples[1]) };
    } else {
      waitingReads = await waiting;
    }
    const connectedBlocked = await connectedWaiting;
    const beforeRelease = measureConnected ? verifySecondCycle({ organization, rentMinor }, 0) : undefined;
    assert.equal(execute(blocked), "t", "The rent worker must still be waiting after both staff reads.");
    const observedLockWaitMs = Math.round(performance.now() - waitStarted);
    const releaseStarted = performance.now();
    held.finish("commit;");
    if (measureConnected) await held.done;
    const [resumedReads, generatedCounts, connectedResumed] = await Promise.all([
      measureStaff("portfolio", primaryReads), workerCompletion, measureConnected?.("afterLockRelease"),
    ]);
    assert.equal(generatedCounts.reduce((total, count) => total + Number(count), 0), unitCount);
    result = { observedLockWaitMs, secondCycleCharges: unitCount, exactScopedQueuePage: true, exactStatementContext: true,
      scopedQueue: summarizePhases(waitingReads[0], resumedReads[0]),
      ownerStatementDraft: summarizePhases(waitingReads[1], resumedReads[1]) };
    if (competing) {
      result.primarySecondCycle = verifySecondCycle({ organization, rentMinor }, unitCount);
      result.competingWorkspaceWhilePrimaryBlocked = { ...otherWorkspace, primaryStillWaitingAfterCompletion: true };
    }
    if (measureConnected) {
      connected = { whileRentBlocked: connectedBlocked, afterLockRelease: connectedResumed,
        lockObservedBeforeAndAfterReads: true, workerWallMs: Math.round(workerFinished - workerStarted),
        releaseToCompletionMs: Math.round(workerFinished - releaseStarted), beforeRelease,
        secondCycle: verifySecondCycle({ organization, rentMinor }, unitCount) };
    }
  } finally {
    held.finish();
    await Promise.allSettled([held.done, worker?.done, competingWorker?.done]);
  }

  const explain = (actor, expression) => {
    const [{ Plan: plan, "Execution Time": elapsedMs }] = JSON.parse(asUser(actor,
      `explain (analyze, buffers, format json) select ${expression};`));
    return { type: plan["Node Type"], elapsedMs, sharedHits: plan["Shared Hit Blocks"],
      sharedReads: plan["Shared Read Blocks"], temporaryWrites: plan["Temp Written Blocks"] };
  };
  const mismatches = Number(execute(`select count(*) from (
    select journal_transaction_id from public.journal_entries where organization_id=${organization}
    group by journal_transaction_id having sum(debit_minor)<>sum(credit_minor)) unmatched;`));
  assert.equal(mismatches, 0);
  return { ...result, ...(connected && { connected }), unbalancedJournals: mismatches, rpcPlanTopLevel: {
    scopedQueue: explain(manager, primaryReads.staffQueue), ownerStatementDraft: explain(admin, primaryReads.staffStatement),
  } };
}
