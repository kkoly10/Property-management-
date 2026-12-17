import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";

export function postApprovedVendorCost(fixture, label, minor) {
  const { sql, command, org, admin, predecessor, owners, createOrder, transition } = fixture;
  const order = createOrder(predecessor, label, minor);
  const workOrder = quote(order.workOrderId);
  transition(predecessor, order.workOrderId, 1, "accept");
  transition(predecessor, order.workOrderId, 2, "schedule");
  transition(predecessor, order.workOrderId, 3, "start");
  assert.equal(transition(predecessor, order.workOrderId, 4, "complete", String(minor)).status, "awaiting_approval");
  let completed;
  for (const owner of owners) {
    const approval = JSON.parse(sql(`select jsonb_build_object('id',id,'version',version) from public.owner_approval_requests
      where organization_id=${org} and work_order_id=${workOrder} and owner_entity_id=${quote(owner.ownerEntityId)} and status='pending';`));
    completed = command(owner.who, `respond_to_owner_approval(${quote(approval.id)},'approved','Reviewed fixture vendor invoice',${approval.version},${quote(randomUUID())})`);
  }
  assert.equal(completed?.workOrderStatus, "completed");
  transition(predecessor, order.workOrderId, completed.workOrderVersion, "close");
  const cost = command(admin, `record_work_order_cost(${org},${workOrder},${minor},'USD','Synthetic approved vendor invoice',${quote(randomUUID())})`);
  return { requestId: order.requestId, workOrderId: order.workOrderId, workOrder, costTransactionId: cost.journalTransactionId,
    costDate: command(admin, `get_work_order_vendor_settlement(${org},${workOrder})`).costDate };
}
