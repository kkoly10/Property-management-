begin;

-- Share the recipient, revision, audit, and outbox handling between estimate and cost review.
create function private.open_work_order_approval_round(
  p_order public.work_orders,p_amount_minor bigint,p_currency_code text,p_actor_id uuid,p_correlation_id uuid,
  p_approval_type text
)
returns integer language plpgsql set search_path='' as $$
declare
  v_owners uuid[];
  v_round integer;
  v_retired integer;
begin
  perform private.lock_authority_write('property_ownership',p_order.property_id);
  v_owners:=private.effective_work_order_approvers(p_order.organization_id,p_order.property_id);
  if cardinality(v_owners)=0 then
    raise exception using errcode='23514',message='OWNER_APPROVER_NOT_CONFIGURED';
  end if;

  select coalesce(max(a.approval_round)+1,1) into v_round
  from public.owner_approval_requests a where a.work_order_id=p_order.id;
  update public.owner_approval_requests set status='canceled',version=version+1
  where work_order_id=p_order.id and approval_round=p_order.owner_approval_round and status='pending';
  get diagnostics v_retired=row_count;

  insert into public.owner_approval_requests(organization_id,property_id,owner_entity_id,work_order_id,approval_type,
    amount_minor,currency_code,requested_by,approval_round)
  select p_order.organization_id,p_order.property_id,owner_id,p_order.id,p_approval_type,
    p_amount_minor,p_currency_code,p_actor_id,v_round from unnest(v_owners) owner_id;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_order.organization_id,p_actor_id,'user',
    case p_approval_type when 'work_order_estimate' then 'owner_approval.estimate_requested' else 'owner_approval.cost_requested' end,
    'work_order',p_order.id,p_correlation_id,jsonb_build_object('round',v_round,'amountMinor',p_amount_minor,
      'currencyCode',p_currency_code,'previousRound',p_order.owner_approval_round,'retiredPendingRequests',v_retired));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_order.organization_id,'owner_approval.requested','work_order',p_order.id,p_correlation_id,
    jsonb_build_object('workOrderId',p_order.id,'approvalType',p_approval_type,'round',v_round,
      'amountMinor',p_amount_minor,'currencyCode',p_currency_code));
  return v_round;
end;
$$;
revoke all on function private.open_work_order_approval_round(public.work_orders,bigint,text,uuid,uuid,text)
  from public,anon,authenticated,service_role;

create or replace function private.open_work_order_cost_approval_round(
  p_order public.work_orders,p_amount_minor bigint,p_currency_code text,p_actor_id uuid,p_correlation_id uuid
)
returns integer language sql set search_path='' as $$
  select private.open_work_order_approval_round(p_order,p_amount_minor,p_currency_code,p_actor_id,p_correlation_id,'work_order_actual_cost');
$$;

create function public.request_work_order_estimate_approval(
  p_organization_id uuid,p_work_order_id uuid,p_amount_minor bigint,p_currency_code text,p_expected_version integer,
  p_reason text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_order public.work_orders%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_reason text:=trim(coalesce(p_reason,''));
  v_key text:=trim(coalesce(p_idempotency_key,''));
  v_correlation uuid:=gen_random_uuid();
  v_hash text;
  v_status text;
  v_round integer;
  v_version integer;
  v_response jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_expected_version is null or p_expected_version<1 or p_amount_minor is null
    or p_amount_minor not between 1 and 9007199254740991
    or length(v_key) not between 8 and 200 or length(v_reason) not between 3 and 240 then
    raise exception using errcode='22023',message='INVALID_WORK_ORDER_ESTIMATE_REVISION';
  end if;

  perform private.lock_authority_write('staff',p_organization_id);
  select * into v_order from public.work_orders w where w.organization_id=p_organization_id and w.id=p_work_order_id for update;
  if not found or not private.has_property_access(v_order.property_id,'maintenance.manage') then
    raise exception using errcode='P0002',message='WORK_ORDER_NOT_FOUND';
  end if;

  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_work_order_id,p_amount_minor,p_currency_code,p_expected_version,v_reason)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor
    and r.route='RequestWorkOrderEstimateApproval' and r.idempotency_key=v_key;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    return v_previous.response_body;
  end if;
  if v_order.version<>p_expected_version then
    raise exception using errcode='40001',message='WORK_ORDER_VERSION_CONFLICT';
  end if;
  if v_order.status not in ('draft','assigned','accepted','scheduled') or not v_order.owner_approval_required
    or v_order.actual_cost_minor is not null or exists (
      select 1 from public.journal_transactions j where j.organization_id=p_organization_id and j.source_id=p_work_order_id
        and j.source_type='work_order' and j.transaction_type='maintenance_cost'
    ) then
    raise exception using errcode='23514',message='WORK_ORDER_ESTIMATE_REVIEW_UNAVAILABLE';
  end if;
  if p_currency_code is null or not exists (
    select 1 from public.properties p join public.accounting_books b
      on b.organization_id=p.organization_id and b.id=p.accounting_book_id
    where p.organization_id=p_organization_id and p.id=v_order.property_id and b.functional_currency_code::text=p_currency_code
  ) then
    raise exception using errcode='23514',message='WORK_ORDER_COST_CURRENCY_MISMATCH';
  end if;

  perform private.lock_authority_write('property_ownership',v_order.property_id);
  v_status:=private.work_order_cost_approval_state(v_order,p_amount_minor,p_currency_code);
  v_round:=v_order.owner_approval_round;
  v_version:=v_order.version;
  if v_order.estimated_cost_minor is distinct from p_amount_minor or v_status not in ('pending','approved') or exists (
    select 1 from public.owner_approval_requests a where a.work_order_id=v_order.id and a.approval_round=v_round
      and (a.approval_type<>'work_order_estimate' or a.amount_minor is distinct from p_amount_minor)
  ) then
    v_round:=private.open_work_order_approval_round(v_order,p_amount_minor,p_currency_code,v_actor,v_correlation,'work_order_estimate');
    v_status:='pending';
    update public.work_orders set estimated_cost_minor=p_amount_minor,currency_code=p_currency_code,
      owner_approval_status=v_status,owner_approval_round=v_round,updated_at=now(),version=version+1
    where id=v_order.id returning version into v_version;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,
      reason,before_data,after_data)
    values (p_organization_id,v_actor,'user','work_order.estimate_revised','work_order',p_work_order_id,v_correlation,v_reason,
      jsonb_build_object('amountMinor',v_order.estimated_cost_minor,'round',v_order.owner_approval_round),
      jsonb_build_object('amountMinor',p_amount_minor,'round',v_round,'version',v_version));
  end if;

  v_response:=jsonb_build_object('workOrderId',p_work_order_id,'version',v_version,'approvalStatus',v_status,
    'approvalRound',v_round,'amountMinor',p_amount_minor,'currencyCode',p_currency_code);
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at,
    state,response_status,response_body,resource_type,resource_id,completed_at)
  values (p_organization_id,v_actor,'RequestWorkOrderEstimateApproval',v_key,v_hash,now()+interval '24 hours',
    'completed',200,v_response,'work_order',p_work_order_id,now());
  return v_response;
end;
$$;
revoke all on function public.request_work_order_estimate_approval(uuid,uuid,bigint,text,integer,text,text)
  from public,anon,service_role;
grant execute on function public.request_work_order_estimate_approval(uuid,uuid,bigint,text,integer,text,text) to authenticated;

commit;
