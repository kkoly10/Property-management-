-- W1: scoped registers, authoritative totals, and independent detail reads.
-- Existing workspace RPCs remain available during application rollout.
begin;

create index maintenance_requests_org_queue_idx
  on public.maintenance_requests(organization_id,created_at desc,id desc);
create index owner_approval_requests_work_order_queue_idx
  on public.owner_approval_requests(work_order_id,requested_at desc,id desc);

create function private.operator_maintenance_item(p_request_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
      'maintenanceRequestId',id,'organizationId',organization_id,'publicReference',public_reference,'propertyName',property_name,'unitCode',unit_code,
      'category',category,'title',title,'description',description,'priorityRequested',priority_requested,
      'officialPriority',priority,'status',status,'accessPermission',access_permission,'preferredTimes',preferred_times,
      'createdAt',created_at,'targetAt',target_at,'evidenceCount',(select count(*) from private.maintenance_request_evidence e where e.maintenance_request_id=visible.id),
      'workOrder',(
        select jsonb_build_object(
          'workOrderId',w.id,'publicReference',w.public_reference,'status',w.status,'scope',w.scope,
          'vendorId',w.vendor_id,'vendorName',ve.display_name,
          'scheduledStart',w.scheduled_start,'scheduledEnd',w.scheduled_end,'startedAt',w.started_at,
          'completedAt',w.completed_at,'completionSummary',w.completion_summary,
          'estimatedCostMinor',w.estimated_cost_minor,'actualCostMinor',w.actual_cost_minor,'currencyCode',w.currency_code,
          'ownerApprovalRequired',w.owner_approval_required,'ownerApprovalStatus',w.owner_approval_status,
          'canceledReason',w.canceled_reason,'version',w.version,
          'evidenceCount',(select count(*) from private.work_order_evidence e where e.work_order_id=w.id),
          'cost',(
            select jsonb_build_object(
              'journalTransactionId',jt.id,
              'amountMinor',(select coalesce(sum(je.debit_minor),0) from public.journal_entries je where je.journal_transaction_id=jt.id),
              'currencyCode',jt.currency_code
            )
            from public.journal_transactions jt
            where jt.organization_id=w.organization_id and jt.source_type='work_order'
              and jt.source_id=w.id and jt.transaction_type='maintenance_cost'
            limit 1
          )
        )
        from public.work_orders w left join public.vendors ve on ve.id=w.vendor_id
        where w.maintenance_request_id=visible.id and w.status<>'canceled'
        order by w.created_at desc,w.id desc limit 1
      )
    )
  from (
    select mr.*,p.name as property_name,u.unit_code
    from public.maintenance_requests mr
    join public.properties p on p.organization_id=mr.organization_id and p.id=mr.property_id
    join public.units u on u.organization_id=mr.organization_id and u.property_id=mr.property_id and u.id=mr.unit_id
    where mr.id=p_request_id
  ) visible
$$;
revoke all on function private.operator_maintenance_item(uuid) from public,anon,authenticated,service_role;

create function private.resident_maintenance_item(p_request_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
        'maintenanceRequestId',mr.id,'publicReference',mr.public_reference,'propertyName',p.name,'unitCode',u.unit_code,
        'category',mr.category,'title',mr.title,'description',mr.description,'priorityRequested',mr.priority_requested,
        'residentVisibleStatus',case mr.status
          when 'new' then 'submitted' when 'triaged' then 'reviewed' when 'scheduled' then 'scheduled'
          when 'in_progress' then 'being_repaired' when 'awaiting_approval' then 'waiting_for_confirmation'
          when 'completed' then 'completed' when 'closed' then 'completed' else 'canceled' end,
        'accessPermission',mr.access_permission,'preferredTimes',mr.preferred_times,'createdAt',mr.created_at,'closedAt',mr.closed_at,
        'evidenceCount',(select count(*) from private.maintenance_request_evidence e where e.maintenance_request_id=mr.id)
      )
  from public.maintenance_requests mr
  join public.properties p on p.organization_id=mr.organization_id and p.id=mr.property_id
  join public.units u on u.organization_id=mr.organization_id and u.property_id=mr.property_id and u.id=mr.unit_id
  where mr.id=p_request_id
$$;
revoke all on function private.resident_maintenance_item(uuid) from public,anon,authenticated,service_role;

create function private.owner_approval_item(p_approval_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
      'approvalRequestId',r.id,
      'ownerEntityId',r.owner_entity_id,
      'ownerName',oe.display_name,
      'propertyName',p.name,
      'unitCode',u.unit_code,
      'workOrderId',w.id,
      'workOrderReference',w.public_reference,
      'workOrderStatus',w.status,
      'scope',w.scope,
      'approvalType',r.approval_type,
      'amountMinor',r.amount_minor,
      'currencyCode',r.currency_code,
      'evidenceCount',(select count(*) from private.work_order_evidence e where e.work_order_id=w.id),
      'status',r.status,
      'reason',d.reason,
      'requestedAt',r.requested_at,
      'decidedAt',r.decided_at,
      'version',r.version
    )
  from public.owner_approval_requests r
  join public.owner_entities oe on oe.id=r.owner_entity_id and oe.organization_id=r.organization_id
  join public.properties p on p.id=r.property_id and p.organization_id=r.organization_id
  join public.work_orders w on w.id=r.work_order_id and w.organization_id=r.organization_id
  left join public.units u on u.id=w.unit_id and u.organization_id=w.organization_id
  left join public.owner_approval_decisions d on d.approval_request_id=r.id
  where r.id=p_approval_id
$$;
revoke all on function private.owner_approval_item(uuid) from public,anon,authenticated,service_role;

create function public.get_operator_maintenance_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_created_at timestamptz;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('open','untriaged','assigned','overdue','history')
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_MAINTENANCE_PAGE';
  end if;
  if p_after_id is not null then
    select mr.created_at into v_created_at
    from public.maintenance_requests mr
    where mr.id=p_after_id and mr.organization_id=p_organization_id
      and (private.has_property_access(mr.property_id,'maintenance.read')
        or private.has_property_access(mr.property_id,'maintenance.manage'));
    if not found then
      raise exception using errcode='22023',message='INVALID_MAINTENANCE_CURSOR';
    end if;
  end if;

  return (
    with scoped as (
      select mr.id,mr.created_at,mr.status,mr.target_at,
        exists(
          select 1 from public.work_orders w
          where w.organization_id=mr.organization_id and w.maintenance_request_id=mr.id
            and w.status not in ('closed','canceled','completed')
        ) as assigned
      from public.maintenance_requests mr
      where mr.organization_id=p_organization_id
        and (private.has_property_access(mr.property_id,'maintenance.read')
          or private.has_property_access(mr.property_id,'maintenance.manage'))
    ), queue as (
      select id,created_at,
        status not in ('closed','canceled') as is_open,
        status='new' as untriaged,
        status not in ('closed','canceled','completed') and assigned as assigned,
        coalesce(target_at<statement_timestamp(),false)
          and status not in ('closed','canceled','completed') as overdue,
        status in ('closed','canceled') as history
      from scoped
    ), matching as (
      select id,created_at from queue
      where case p_view when 'open' then is_open when 'untriaged' then untriaged
        when 'assigned' then assigned when 'overdue' then overdue else history end
        and (p_after_id is null or (created_at,id)<(v_created_at,p_after_id))
      order by created_at desc,id desc
      limit p_limit+1
    ), page as (
      select id,created_at from matching order by created_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object(
        'open',count(*) filter (where is_open),
        'untriaged',count(*) filter (where untriaged),
        'assigned',count(*) filter (where assigned),
        'overdue',count(*) filter (where overdue),
        'history',count(*) filter (where history)
      ) from queue),
      'items',coalesce((select jsonb_agg(private.operator_maintenance_item(id) order by created_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select id from page order by created_at,id limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_operator_maintenance_page(uuid,text,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_maintenance_page(uuid,text,uuid,integer) to authenticated;

create function public.get_operator_maintenance_detail(p_organization_id uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  return jsonb_build_object('items',coalesce((
    select jsonb_build_array(private.operator_maintenance_item(mr.id))
    from public.maintenance_requests mr
    where mr.id=p_request_id and mr.organization_id=p_organization_id
      and (private.has_property_access(mr.property_id,'maintenance.read')
        or private.has_property_access(mr.property_id,'maintenance.manage'))
  ),'[]'::jsonb));
end;
$$;
revoke all on function public.get_operator_maintenance_detail(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_maintenance_detail(uuid,uuid) to authenticated;

create function public.get_resident_maintenance_page(p_view text,p_after_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_created_at timestamptz;
begin
  if p_view is null or p_view not in ('open','history')
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_MAINTENANCE_PAGE';
  end if;
  if p_after_id is not null then
    select mr.created_at into v_created_at
    from public.maintenance_requests mr
    where mr.id=p_after_id and mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id);
    if not found then
      raise exception using errcode='22023',message='INVALID_MAINTENANCE_CURSOR';
    end if;
  end if;

  return (
    with scoped as (
      select mr.id,mr.created_at,mr.status not in ('completed','closed','canceled') as is_open
      from public.maintenance_requests mr
      where mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id)
    ), matching as (
      select id,created_at from scoped
      where is_open=(p_view='open') and (p_after_id is null or (created_at,id)<(v_created_at,p_after_id))
      order by created_at desc,id desc
      limit p_limit+1
    ), page as (
      select id,created_at from matching order by created_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'tenancies',coalesce((
      select jsonb_agg(jsonb_build_object(
        'tenancyId',t.id,'organizationId',t.organization_id,'propertyName',p.name,'unitCode',u.unit_code
      ) order by p.name,u.unit_code)
      from public.tenancies t join public.properties p on p.id=t.property_id join public.units u on u.id=t.unit_id
      where t.status in ('scheduled','active','notice_given','move_out_in_progress') and private.is_resident_for_tenancy(t.id)
    ),'[]'::jsonb),
      'summary',(select jsonb_build_object(
        'open',count(*) filter (where is_open),
        'history',count(*) filter (where not is_open)
      ) from scoped),
      'items',coalesce((select jsonb_agg(private.resident_maintenance_item(id) order by created_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select id from page order by created_at,id limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_resident_maintenance_page(text,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_resident_maintenance_page(text,uuid,integer) to authenticated;

create function public.get_resident_maintenance_detail(p_request_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('items',coalesce((
    select jsonb_build_array(private.resident_maintenance_item(mr.id))
    from public.maintenance_requests mr
    where mr.id=p_request_id and mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id)
  ),'[]'::jsonb))
$$;
revoke all on function public.get_resident_maintenance_detail(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_resident_maintenance_detail(uuid) to authenticated;

create function public.get_owner_approval_page(p_view text,p_after_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_requested_at timestamptz;
begin
  if p_view is null or p_view not in ('pending','history')
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_APPROVAL_PAGE';
  end if;
  if p_after_id is not null then
    select r.requested_at into v_requested_at
    from public.owner_approval_requests r
    where r.id=p_after_id and private.is_owner_entity_for_property(r.owner_entity_id,r.property_id);
    if not found then
      raise exception using errcode='22023',message='INVALID_APPROVAL_CURSOR';
    end if;
  end if;

  return (
    with scoped as (
      select r.id,r.requested_at,r.status='pending' as pending
      from public.owner_approval_requests r
      where private.is_owner_entity_for_property(r.owner_entity_id,r.property_id)
    ), matching as (
      select id,requested_at from scoped
      where pending=(p_view='pending') and (p_after_id is null or (requested_at,id)<(v_requested_at,p_after_id))
      order by requested_at desc,id desc
      limit p_limit+1
    ), page as (
      select id,requested_at from matching order by requested_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object(
        'pending',count(*) filter (where pending),
        'history',count(*) filter (where not pending)
      ) from scoped),
      'items',coalesce((select jsonb_agg(private.owner_approval_item(id) order by requested_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select id from page order by requested_at,id limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_owner_approval_page(text,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_owner_approval_page(text,uuid,integer) to authenticated;

create function public.get_owner_approval_detail(p_approval_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('items',coalesce((
    select jsonb_build_array(private.owner_approval_item(r.id))
    from public.owner_approval_requests r
    where r.id=p_approval_id and private.is_owner_entity_for_property(r.owner_entity_id,r.property_id)
  ),'[]'::jsonb))
$$;
revoke all on function public.get_owner_approval_detail(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_owner_approval_detail(uuid) to authenticated;

create function public.get_operator_work_order_approvals(
  p_organization_id uuid,p_work_order_id uuid,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_property_id uuid;
  v_requested_at timestamptz;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_APPROVAL_PAGE';
  end if;

  select w.property_id into v_property_id from public.work_orders w
  where w.id=p_work_order_id and w.organization_id=p_organization_id;
  if not found or not (private.has_property_access(v_property_id,'maintenance.manage')
    or private.has_property_access(v_property_id,'owner.manage')) then
    return jsonb_build_object('items','[]'::jsonb,'nextId',null);
  end if;
  if p_after_id is not null then
    select r.requested_at into v_requested_at from public.owner_approval_requests r
    where r.id=p_after_id and r.organization_id=p_organization_id and r.work_order_id=p_work_order_id;
    if not found then
      raise exception using errcode='22023',message='INVALID_APPROVAL_CURSOR';
    end if;
  end if;

  return (
    with matching as (
      select r.id,r.requested_at
      from public.owner_approval_requests r
      where r.organization_id=p_organization_id and r.work_order_id=p_work_order_id
        and (p_after_id is null or (r.requested_at,r.id)<(v_requested_at,p_after_id))
      order by r.requested_at desc,r.id desc
      limit p_limit+1
    ), page as (
      select id,requested_at from matching order by requested_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(private.owner_approval_item(id) order by requested_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select id from page order by requested_at,id limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_operator_work_order_approvals(uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_work_order_approvals(uuid,uuid,uuid,integer) to authenticated;

commit;
