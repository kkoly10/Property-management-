-- Keep the reviewed PDF available on both renewal paths under the existing manage gate.
create or replace function public.get_tenancy_renewal(p_organization_id uuid,p_tenancy_id uuid)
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
  if v_manage and v_t.status='active' then
    select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'documentId',d.id,'label',d.title||' · version '||v.version_number)
      order by d.title,v.version_number),'[]'::jsonb) into v_docs
    from public.documents d join public.document_versions v on v.document_id=d.id and v.organization_id=d.organization_id
    where d.organization_id=p_organization_id and d.property_id=v_t.property_id
      and (d.unit_id is null or d.unit_id=v_t.unit_id) and d.tenancy_id is null and d.status='active'
      and d.document_type='signed_lease' and v.upload_status='clean' and v.mime_type='application/pdf'
      and v.storage_bucket='private-documents' and v.sha256_hex is not null
      and not exists(select 1 from public.document_versions later where later.document_id=d.id and later.version_number>v.version_number)
      and not exists(select 1 from private.rental_agreement_filings f where f.document_id=d.id)
      and not exists(select 1 from private.tenancy_renewals r where r.document_id=d.id and r.state<>'canceled');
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
