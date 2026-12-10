import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";

export function seedOperatorOwnerApprovalBacklog({ sql, org, admin, property, unit }, count, pendingOrders, prefix) {
  sql(`insert into public.maintenance_requests(organization_id,property_id,unit_id,public_reference,category,title,description,status)
    select ${org},${property},${unit},${quote(prefix)}||n,'plumbing','Synthetic approval queue work',
      'Synthetic repair for authorized approval pagination.',
      case when n<=${pendingOrders} then 'awaiting_approval'::public.maintenance_status else 'new'::public.maintenance_status end
    from generate_series(1,${count}) n;
    insert into public.work_orders(organization_id,maintenance_request_id,property_id,unit_id,public_reference,status,
      scope,estimated_cost_minor,currency_code,owner_approval_required,owner_approval_status,created_by)
    select r.organization_id,r.id,r.property_id,r.unit_id,'WO-'||r.public_reference,'awaiting_approval',
      'Synthetic repair scope',15000,'USD',true,'pending',${quote(admin.id)}
    from public.maintenance_requests r where r.organization_id=${org} and r.property_id=${property}
      and r.public_reference like ${quote(prefix + "%")} and r.status='awaiting_approval';`);
}

export function seedReplacedOperatorApprovalWorkOrder({ createOrder, command, org, predecessor }) {
  const retired = createOrder(predecessor, "canceled estimate retained", 9500);
  assert.equal(command(predecessor, `transition_work_order(${quote(retired.workOrderId)},${retired.version ?? 1},'cancel',
    'The work order was replaced.',null,null,null,null,null,${quote(randomUUID())})`).status, "canceled");
  const replacement = command(predecessor, `create_and_assign_work_order(${org},${quote(retired.requestId)},null,
    'New replacement scope',null,null,null,null,false,null,${quote(randomUUID())})`);
  return { retired, replacement };
}
