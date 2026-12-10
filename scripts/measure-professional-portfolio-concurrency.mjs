import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

function runSession(connect, name, statements) {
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
  child.stdin.write(`set application_name='${name}'; set statement_timeout='30s';\n${statements}\n`);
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

export async function measureConcurrentPortfolioWork({ connect, execute, asUser, admin, manager, organization, book,
  property, owner, fixtureDate, periodEnd, schedules, chargeBatchLimit, unitCount, unitsPerProperty, pageSize }) {
  const nextPeriod = `((${fixtureDate}::date + interval '1 month')::date)`;
  const staffQueue = `public.get_operator_maintenance_page(${organization},'open',null,${pageSize})`;
  const staffStatement = `public.get_owner_statement_draft(${organization},${book},${owner},${property},${fixtureDate},${periodEnd})`;
  // Capture the fixture's expected first page from base records in the assigned property.
  const expectedQueueIds = execute(`select jsonb_agg(id order by created_at desc,id desc) from (
    select id,created_at from public.maintenance_requests
    where organization_id=${organization} and property_id=${property} and status not in ('closed','canceled')
    order by created_at desc,id desc limit ${pageSize}) first_page;`);
  assert.equal(JSON.parse(expectedQueueIds).length, pageSize);
  const queueScope = `payload#>>'{summary,open}'='${unitsPerProperty}' and
    (select jsonb_agg(item->'maintenanceRequestId' order by position)
      from jsonb_array_elements(payload->'items') with ordinality as page(item,position))='${expectedQueueIds}'::jsonb`;
  const statementScope = `(payload->>'incomeMinor')::bigint>0 and payload->>'organizationId'=${organization}
    and payload->>'accountingBookId'=${book} and payload->>'ownerEntityId'=${owner} and payload->>'propertyId'=${property}
    and payload->>'periodStart'=${fixtureDate} and payload->>'periodEnd'=${periodEnd}`;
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

  function measureStaff() {
    return Promise.all([
      measureRead("portfolio_scoped_staff", manager, staffQueue, queueScope),
      measureRead("portfolio_book_staff", admin, staffStatement, statementScope),
    ]);
  }

  let worker;
  let result;
  try {
    await Promise.race([
      waitForState("select exists(select 1 from pg_stat_activity where application_name='portfolio_schedule_holder' and state='idle in transaction');"),
      held.done.then(() => assert.fail("The schedule holder exited before opening the transaction.")),
    ]);
    const commands = [];
    for (let offset = 0; offset < schedules.length; offset += chargeBatchLimit) {
      const batch = schedules.slice(offset, offset + chargeBatchLimit);
      commands.push(`select public.generate_recurring_charges(${nextPeriod},array[${batch.join(",")}]::uuid[],
        'benchmark-concurrent-rent-${offset}')->>'generatedCount';`);
    }
    worker = runSession(connect, "portfolio_rent_worker", `set role service_role; ${commands.join("\n")}`);
    worker.finish();
    const blocked = `select exists(select 1 from pg_stat_activity worker join pg_stat_activity holder
      on holder.pid=any(pg_blocking_pids(worker.pid)) where worker.application_name='portfolio_rent_worker'
      and holder.application_name='portfolio_schedule_holder' and worker.wait_event_type='Lock');`;
    await Promise.race([waitForState(blocked), worker.done.then(() => assert.fail("Worker bypassed the held schedule."))]);
    const waitStarted = performance.now();
    const waitingReads = await measureStaff();
    assert.equal(execute(blocked), "t", "The rent worker must still be waiting after both staff reads.");
    const observedLockWaitMs = Math.round(performance.now() - waitStarted);
    held.finish("commit;");
    const [resumedReads, generatedCounts] = await Promise.all([measureStaff(), worker.done]);
    assert.equal(generatedCounts.reduce((total, count) => total + Number(count), 0), unitCount);
    result = { observedLockWaitMs, secondCycleCharges: unitCount, exactScopedQueuePage: true, exactStatementContext: true,
      scopedQueue: summarizePhases(waitingReads[0], resumedReads[0]),
      ownerStatementDraft: summarizePhases(waitingReads[1], resumedReads[1]) };
  } finally {
    held.finish();
    await Promise.allSettled([held.done, worker?.done]);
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
  return { ...result, unbalancedJournals: mismatches, rpcPlanTopLevel: {
    scopedQueue: explain(manager, staffQueue), ownerStatementDraft: explain(admin, staffStatement),
  } };
}
