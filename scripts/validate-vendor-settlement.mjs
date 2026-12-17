import { randomUUID } from "node:crypto";

export async function validateVendorSettlement(db, { assert, expectDatabaseError, organizationId, workOrderId, admin, outsider }) {
  async function act(user, assurance = "aal2") {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal',$2,false),set_config('request.jwt.claims','',false)", [user, assurance]);
  }
  const query = async (sql, values) => (await db.query(sql, values)).rows[0].result;
  const workspace = () => query("select public.get_work_order_vendor_settlement($1,$2) as result", [organizationId, workOrderId]);
  const readiness = () => query("select public.get_organization_closure_readiness($1)->'counts'->>'openVendorPayables' as result", [organizationId]);
  const date = await query("select (now() at time zone 'America/New_York')::date::text as result");
  const record = (operation, reference) => query("select public.record_work_order_vendor_settlement($1,$2,$3,$4,'check',$5) as result",
    [organizationId, workOrderId, operation, date, reference]);
  const reverse = (operation, id, reason) => query("select public.record_work_order_vendor_settlement($1,$2,$3,null,null,null,$4,$5) as result",
    [organizationId, workOrderId, operation, id, reason]);
  await act(admin, "aal1");
  await expectDatabaseError(() => record(randomUUID(),"Vendor check #125"), "MFA_REQUIRED");
  await act(outsider);
  await expectDatabaseError(() => workspace(), "ORGANIZATION_SCOPE_DENIED");
  await act(admin);
  const before = await workspace();
  assert(before && Number(before.amountMinor) === 32000 && before.records.length === 0, "The posted vendor payable is not available.");
  const openBefore = Number(await readiness());
  const key = randomUUID();
  const id = await record(key,"Vendor check #125");
  assert((await record(key,"Vendor check #125"))===id, "The external payment did not replay.");
  await expectDatabaseError(() => record(key,"Different check"), "IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => record(randomUUID(),"Another check"), "VENDOR_PAYABLE_ALREADY_SETTLED");
  assert(Number(await readiness()) === openBefore - 1, "The settled payable still blocks closure readiness.");
  const reverseKey = randomUUID();
  const reason = "Check was voided externally.";
  assert(await reverse(reverseKey,id,reason) === id && await reverse(reverseKey,id,reason) === id, "The offsetting correction did not replay.");
  assert((await workspace()).records[0].reversalReason === reason && Number(await readiness()) === openBefore,
    "The correction did not preserve history and reopen the payable.");
  await db.exec("reset role");
  const lines = (await db.query(`select j.transaction_type,a.account_code,e.debit_minor::int,e.credit_minor::int
    from private.vendor_payable_settlements s join public.journal_transactions j
      on j.id in (s.settlement_transaction_id,s.reversal_transaction_id)
    join public.journal_entries e on e.journal_transaction_id=j.id
    join public.ledger_accounts a on a.id=e.ledger_account_id
    where s.id=$1 order by j.transaction_type,a.account_code`,[id])).rows;
  assert(JSON.stringify(lines.map(({account_code,debit_minor,credit_minor}) => [account_code,debit_minor,credit_minor]))
    ===JSON.stringify([["1040",0,32000],["2000",32000,0],["1040",32000,0],["2000",0,32000]]),
  "Settlement and correction must affect only the exact cash and original liability sides.");
  return { balancedDischarge:true, correctionReopens:true, exactReplay:true, ownerExpenseUnchanged:true };
}
