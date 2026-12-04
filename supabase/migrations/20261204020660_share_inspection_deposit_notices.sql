begin;

create table private.inspection_deposit_notices (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references private.condition_inspection_deliveries(id),
  entry_id uuid not null references private.tenancy_deposit_entries(id),
  explanation text not null check (length(explanation) between 10 and 1000),
  shared_by uuid not null references auth.users(id),
  shared_at timestamptz not null default statement_timestamp(),
  unique (delivery_id,entry_id)
);
alter table private.inspection_deposit_notices enable row level security;
revoke all on private.inspection_deposit_notices from public,anon,authenticated,service_role;

create function private.require_deposit_notice_scope(p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid)
returns void language plpgsql stable set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if not exists(select 1 from private.tenancy_condition_inspections i join public.tenancies t
    on t.organization_id=i.organization_id and t.id=i.tenancy_id
    where i.id=p_inspection_id and i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id
      and i.purpose='move_out' and i.finalized_at is not null
      and private.has_property_access(t.property_id,'lease.manage')
      and private.has_property_access(t.property_id,'finance.manage')) then
    raise exception using errcode='42501',message='DEPOSIT_NOTICE_SCOPE_DENIED';
  end if;
end;
$$;
revoke all on function private.require_deposit_notice_scope(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.get_inspection_deposit_notice_options(p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_deposit_notice_scope(p_organization_id,p_tenancy_id,p_inspection_id);
  return jsonb_build_object(
    'recipients',coalesce((select jsonb_agg(jsonb_build_object('deliveryId',d.id,'label',r.label) order by r.label,d.id)
      from private.condition_inspection_deliveries d
      join private.condition_inspection_recipients(p_inspection_id) r
        on r.relationship_id=d.relationship_id and r.user_id=d.recipient_user_id
      where d.inspection_id=p_inspection_id),'[]'::jsonb),
    'entries',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'version',e.version,'kind',e.kind,
      'amountMinor',e.amount_minor::text,'currency',e.currency_code,'effectiveOn',e.effective_on) order by e.version desc)
      from private.tenancy_deposit_entries e
      where e.organization_id=p_organization_id and e.tenancy_id=p_tenancy_id and (
        e.kind='refund' or (e.kind='deduction' and exists(select 1 from private.condition_inspection_evidence x
          where x.inspection_id=p_inspection_id and x.evidence_version_id=e.evidence_version_id))
        or (e.kind='correction' and exists(select 1 from private.inspection_deposit_notices n
          join private.condition_inspection_deliveries d on d.id=n.delivery_id
          where d.inspection_id=p_inspection_id and n.entry_id=e.target_id))
      )),'[]'::jsonb)
  );
end;
$$;
revoke all on function public.get_inspection_deposit_notice_options(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.get_inspection_deposit_notice_options(uuid,uuid,uuid) to authenticated;

create function public.share_inspection_deposit_notice(
  p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid,p_delivery_id uuid,p_entry_id uuid,p_explanation text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_entry private.tenancy_deposit_entries%rowtype;
  v_existing private.inspection_deposit_notices%rowtype;
  v_explanation text:=nullif(trim(p_explanation),'');
  v_id uuid;
begin
  perform private.enter_organization_context(p_organization_id);
  perform private.lock_authority_write('staff',p_organization_id);
  perform private.require_deposit_notice_scope(p_organization_id,p_tenancy_id,p_inspection_id);
  if v_explanation is null or length(v_explanation) not between 10 and 1000 then
    raise exception using errcode='22023',message='DEPOSIT_NOTICE_INPUT_INVALID';
  end if;
  perform 1 from public.user_relationships ur join private.condition_inspection_deliveries d on d.relationship_id=ur.id
    where d.id=p_delivery_id and d.inspection_id=p_inspection_id for share of ur;
  if not found or not exists(select 1 from private.condition_inspection_deliveries d
    join private.condition_inspection_recipients(p_inspection_id) r
      on r.relationship_id=d.relationship_id and r.user_id=d.recipient_user_id
    where d.id=p_delivery_id and d.inspection_id=p_inspection_id) then
    raise exception using errcode='42501',message='DEPOSIT_NOTICE_RECIPIENT_UNAVAILABLE';
  end if;
  select * into v_entry from private.tenancy_deposit_entries e
    where e.id=p_entry_id and e.organization_id=p_organization_id and e.tenancy_id=p_tenancy_id;
  if not found or v_entry.kind not in ('deduction','refund','correction')
    or (v_entry.kind='deduction' and not exists(select 1 from private.condition_inspection_evidence x
      where x.inspection_id=p_inspection_id and x.evidence_version_id=v_entry.evidence_version_id))
    or (v_entry.kind='correction' and not exists(select 1 from private.inspection_deposit_notices n
      where n.delivery_id=p_delivery_id and n.entry_id=v_entry.target_id)) then
    raise exception using errcode='P0002',message='DEPOSIT_NOTICE_ENTRY_UNAVAILABLE';
  end if;
  insert into private.inspection_deposit_notices(delivery_id,entry_id,explanation,shared_by)
    values(p_delivery_id,p_entry_id,v_explanation,auth.uid()) on conflict do nothing returning id into v_id;
  if v_id is null then
    select * into strict v_existing from private.inspection_deposit_notices where delivery_id=p_delivery_id and entry_id=p_entry_id;
    if v_existing.explanation<>v_explanation then
      raise exception using errcode='23505',message='DEPOSIT_NOTICE_ALREADY_SHARED';
    end if;
    return v_existing.id;
  end if;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,auth.uid(),'user','tenancy.deposit_notice_shared','tenancy_deposit_entry',p_entry_id,v_id,
      jsonb_build_object('noticeId',v_id,'deliveryId',p_delivery_id));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(p_organization_id,'tenancy.deposit_notice_shared','tenancy_deposit_entry',p_entry_id,v_id,jsonb_build_object('noticeId',v_id));
  return v_id;
end;
$$;
revoke all on function public.share_inspection_deposit_notice(uuid,uuid,uuid,uuid,uuid,text) from public,anon,service_role;
grant execute on function public.share_inspection_deposit_notice(uuid,uuid,uuid,uuid,uuid,text) to authenticated;

create function public.get_my_inspection_deposit_notices(p_delivery_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',n.id,'kind',e.kind,'amountMinor',e.amount_minor::text,
    'currency',e.currency_code,'effectiveOn',e.effective_on,'explanation',n.explanation,
    'correctedNoticeId',previous.id,'hasCorrection',exists(select 1 from private.tenancy_deposit_entries correction
      where correction.kind='correction' and correction.target_id=e.id)) order by n.shared_at desc,e.version desc),'[]'::jsonb)
  from private.inspection_deposit_notices n
  join private.tenancy_deposit_entries e on e.id=n.entry_id
  left join private.inspection_deposit_notices previous on previous.delivery_id=n.delivery_id and previous.entry_id=e.target_id
    and e.kind='correction'
  where n.delivery_id=p_delivery_id and private.can_read_condition_inspection_delivery(n.delivery_id);
$$;
revoke all on function public.get_my_inspection_deposit_notices(uuid) from public,anon,service_role;
grant execute on function public.get_my_inspection_deposit_notices(uuid) to authenticated;

commit;
