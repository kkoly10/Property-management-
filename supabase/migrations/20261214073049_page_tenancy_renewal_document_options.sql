begin;

-- The shared predicate is only callable by the scoped renewal readers.
create function private.eligible_tenancy_renewal_documents(p_organization_id uuid,p_property_id uuid,p_unit_id uuid)
returns table(id uuid,document_id uuid,title text,version_number integer) language sql stable set search_path='' as $$
  select v.id,d.id,d.title,v.version_number
  from public.documents d
  join lateral (
    select dv.id,dv.version_number,dv.upload_status,dv.mime_type,dv.storage_bucket,dv.sha256_hex
    from public.document_versions dv where dv.document_id=d.id and dv.organization_id=d.organization_id
    order by dv.version_number desc limit 1
  ) v on true
  where d.organization_id=p_organization_id and d.property_id=p_property_id
    and (d.unit_id is null or d.unit_id=p_unit_id) and d.tenancy_id is null and d.status='active'
    and d.document_type='signed_lease' and v.upload_status='clean' and v.mime_type='application/pdf'
    and v.storage_bucket='private-documents' and v.sha256_hex is not null
    and not exists(select 1 from private.rental_agreement_filings f where f.document_id=d.id)
    and not exists(select 1 from private.tenancy_renewals r where r.document_id=d.id and r.state<>'canceled')
$$;
revoke all on function private.eligible_tenancy_renewal_documents(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function private.read_tenancy_renewal(
  p_organization_id uuid,p_tenancy_id uuid,p_include_document_options boolean
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_t public.tenancies%rowtype;
  v_l public.leases%rowtype;
  v_p public.properties%rowtype;
  v_schedule public.charge_schedules%rowtype;
  v_manage boolean;
  v_today date;
  v_docs jsonb;
  v_review text;
  v_renewal_owner boolean;
begin
  if (select auth.uid()) is null then raise exception using errcode='P0002',message='RENEWAL_TENANCY_NOT_FOUND'; end if;
  select * into v_t from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
  if not found then raise exception using errcode='P0002',message='RENEWAL_TENANCY_NOT_FOUND'; end if;
  select * into strict v_l from public.leases where id=v_t.lease_id and organization_id=p_organization_id;
  select * into strict v_p from public.properties where id=v_t.property_id and organization_id=p_organization_id;
  select * into v_schedule from public.charge_schedules s where s.organization_id=p_organization_id
    and s.tenancy_id=p_tenancy_id and s.charge_type='rent' and s.ends_on=v_l.end_date
    order by s.created_at desc,s.id limit 1;
  v_today:=(now() at time zone v_p.time_zone)::date;
  v_manage:=private.has_property_access(v_t.property_id,'lease.manage')
    and private.has_property_access(v_t.property_id,'finance.manage')
    and private.has_property_access(v_t.property_id,'documents.manage');
  v_renewal_owner:=v_manage and private.is_rent_change_renewal_owner(p_organization_id);
  if v_renewal_owner and v_l.end_date>=v_today then
    v_review:=private.renewal_rent_change_review(v_t,v_l,v_schedule);
  end if;
  if p_include_document_options and v_manage and v_t.status='active' then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'documentId',document_id,'label',title||' · version '||version_number)
      order by title,version_number,id),'[]'::jsonb) into v_docs
    from private.eligible_tenancy_renewal_documents(p_organization_id,v_t.property_id,v_t.unit_id);
  end if;
  return jsonb_build_object('tenancyId',v_t.id,'tenancyStatus',v_t.status,'householdName',(select h.display_name
      from public.households h where h.organization_id=p_organization_id and h.id=v_t.household_id),
    'propertyName',v_p.name,'currentLeaseId',v_l.id,'currentStart',v_l.start_date,'currentEnd',v_l.end_date,
    'renewalStart',v_l.end_date+1,
    'localToday',v_today,'rentMinor',v_l.rent_amount_minor::text,'currency',v_l.currency_code,'cadence',v_l.rent_frequency,
    'firstContinuingChargeOn',case when v_l.rent_amount_minor>0 then
      private.first_renewal_rent_date(v_schedule.cadence,v_schedule.starts_on,v_schedule.due_day,v_l.end_date+1) end,
    'rentChange',case when v_renewal_owner then jsonb_build_object('revision',v_review,
      'mfaVerified',coalesce(auth.jwt()->>'aal','aal1')='aal2') end,
    'canManage',v_manage,'canSchedule',coalesce(v_manage and v_t.status='active' and v_l.status='active' and v_l.end_date>=v_today
      and v_schedule.id is not null and v_schedule.due_day is not null and v_schedule.cadence<>'custom'
      and v_schedule.status in ('active','ended')
      and v_t.possession_end=v_l.end_date,false),'documents',coalesce(v_docs,'[]'::jsonb),
    'renewals',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'state',r.state,'startOn',r.start_on,'endOn',r.end_on,
      'priorStart',prior.start_date,'priorEnd',prior.end_date,'firstChargeOn',r.first_charge_on,'effectiveAt',r.effective_at,
      'signedDocument',case when v_manage then jsonb_build_object('documentId',r.document_id,'versionId',r.document_version_id) end)
      ||case when r.amended_rent_minor is null then '{}'::jsonb else jsonb_build_object('amendedRent',jsonb_build_object(
        'amountMinor',r.amended_rent_minor::text,'approvalRevision',r.approval_sha256)) end
      order by r.created_at desc,r.id) from private.tenancy_renewals r
      join public.leases prior on prior.organization_id=r.organization_id and prior.id=r.prior_lease_id
      where r.organization_id=p_organization_id and r.tenancy_id=p_tenancy_id),'[]'::jsonb));
end
$$;

revoke all on function private.read_tenancy_renewal(uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function private.read_tenancy_renewal(uuid,uuid,boolean) to authenticated;

-- Keep the original RPC and its grants for existing application builds.
create or replace function public.get_tenancy_renewal(p_organization_id uuid,p_tenancy_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  return private.read_tenancy_renewal(p_organization_id,p_tenancy_id,true);
end;
$$;

create function public.get_tenancy_renewal_summary(p_organization_id uuid,p_tenancy_id uuid)
returns jsonb language sql stable security invoker set search_path=''
begin atomic
  select private.read_tenancy_renewal(p_organization_id,p_tenancy_id,false);
end;
revoke all on function public.get_tenancy_renewal_summary(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_tenancy_renewal_summary(uuid,uuid) to authenticated;

create function private.read_tenancy_renewal_document_page(
  p_organization_id uuid,p_tenancy_id uuid,p_query text,p_after_id uuid,p_selected_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_t public.tenancies%rowtype;
  v_query text:=lower(trim(coalesce(p_query,'')));
begin
  if length(v_query)>80 or p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_RENEWAL_DOCUMENT_PAGE';
  end if;
  if (select auth.uid()) is null then raise exception using errcode='P0002',message='RENEWAL_TENANCY_NOT_FOUND'; end if;
  select * into v_t from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
  if not found then raise exception using errcode='P0002',message='RENEWAL_TENANCY_NOT_FOUND'; end if;
  if v_t.status<>'active' or not (private.has_property_access(v_t.property_id,'lease.manage')
    and private.has_property_access(v_t.property_id,'finance.manage')
    and private.has_property_access(v_t.property_id,'documents.manage')) then
    return jsonb_build_object('items','[]'::jsonb,'total',0,'nextId',null,'selected',null,
      'invalidCursor',false,'scopeUnavailable',true);
  end if;

  return (
    with eligible as materialized (
      select id,document_id,title,version_number
      from private.eligible_tenancy_renewal_documents(p_organization_id,v_t.property_id,v_t.unit_id)
    ), matching as (
      select * from eligible where v_query='' or strpos(lower(title),v_query)>0
    ), anchor as (
      select title,version_number,id from matching where id=p_after_id
    ), candidates as (
      select * from matching
      where p_after_id is null or (title,version_number,id)>(select title,version_number,id from anchor)
      order by title,version_number,id limit p_limit+1
    ), page as (
      select * from candidates order by title,version_number,id limit p_limit
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(jsonb_build_object('id',id,'documentId',document_id,
        'label',title||' · version '||version_number) order by title,version_number,id) from page),'[]'::jsonb),
      'total',(select count(*) from matching),
      'nextId',case when (select count(*) from candidates)>p_limit then (
        select id from page order by title desc,version_number desc,id desc limit 1
      ) end,
      'selected',(select jsonb_build_object('id',id,'documentId',document_id,'label',title||' · version '||version_number)
        from eligible where id=p_selected_id),
      'invalidCursor',p_after_id is not null and not exists(select 1 from anchor),
      'scopeUnavailable',false
    )
  );
end;
$$;
revoke all on function private.read_tenancy_renewal_document_page(uuid,uuid,text,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function private.read_tenancy_renewal_document_page(uuid,uuid,text,uuid,uuid,integer) to authenticated;

create function public.get_tenancy_renewal_document_page(
  p_organization_id uuid,p_tenancy_id uuid,p_query text,p_after_id uuid,p_selected_id uuid,p_limit integer
)
returns jsonb language sql stable security invoker set search_path=''
begin atomic
  select private.read_tenancy_renewal_document_page(p_organization_id,p_tenancy_id,p_query,p_after_id,p_selected_id,p_limit);
end;
revoke all on function public.get_tenancy_renewal_document_page(uuid,uuid,text,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_tenancy_renewal_document_page(uuid,uuid,text,uuid,uuid,integer) to authenticated;

commit;
