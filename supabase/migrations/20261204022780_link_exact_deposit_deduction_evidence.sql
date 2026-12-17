begin;

-- History can reopen only an original currently eligible for this recorded deduction.
create or replace function public.get_tenancy_deposit(p_organization_id uuid,p_tenancy_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_tenancy public.tenancies%rowtype;
  v_currency text;
  v_today date;
  v_result jsonb;
  v_evidence jsonb;
  v_can_manage boolean;
begin
  select * into v_tenancy from public.tenancies t
  where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and (private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage'));
  if not found then raise exception using errcode='P0002',message='TENANCY_DEPOSIT_NOT_FOUND'; end if;
  v_can_manage:=private.has_property_access(v_tenancy.property_id,'finance.manage');
  select a.currency_code,(now() at time zone p.time_zone)::date into strict v_currency,v_today
  from public.properties p join public.receivable_accounts a on a.organization_id=p.organization_id
  where p.id=v_tenancy.property_id and p.organization_id=p_organization_id and a.id=v_tenancy.receivable_account_id;

  with entries as (
    select e.*,exists(select 1 from private.tenancy_deposit_entries c where c.target_id=e.id and c.kind='correction') as corrected
    from private.tenancy_deposit_entries e where e.organization_id=p_organization_id and e.tenancy_id=p_tenancy_id
  ), balance as (
    select coalesce(max(version),0) as version,
      coalesce(sum(amount_minor) filter (where kind='receipt' and not corrected),0) as received,
      coalesce(sum(amount_minor) filter (where kind in ('refund','deduction','other') and not corrected),0) as disposed
    from entries
  )
  select jsonb_build_object('tenancyId',p_tenancy_id,'canManage',v_can_manage,
    'currency',coalesce((select e.currency_code from entries e where e.version=1),v_currency),'localToday',v_today,
    'version',b.version,'obligationMinor',(select e.amount_minor::text from entries e where e.kind='obligation' order by e.version desc limit 1),
    'receivedMinor',b.received::text,'disposedMinor',b.disposed::text,'heldMinor',(b.received-b.disposed)::text,
    'entries',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'version',e.version,
      'amountMinor',e.amount_minor::text,'effectiveOn',e.effective_on,'targetId',e.target_id,'reference',e.reference,
      'detail',e.detail,'custodian',e.custodian,'evidenceVersionId',e.evidence_version_id,'noticeReference',e.notice_reference,
      'approvalReference',e.approval_reference,'corrected',e.corrected,
      'remainingMinor',case when e.kind='receipt' and not e.corrected then (e.amount_minor-coalesce((
        select sum(d.amount_minor) from entries d where d.target_id=e.id and d.kind in ('refund','deduction','other')
          and not d.corrected),0))::text end)
      order by e.version desc) from entries e),'[]'::jsonb))
  into v_result from balance b;

  if v_can_manage and (private.has_property_access(v_tenancy.property_id,'documents.read')
    or private.has_property_access(v_tenancy.property_id,'documents.manage')) then
    select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'label',d.title||' · version '||v.version_number,
      'documentId',case when pinned.evidence_version_id is not null then d.id end)
      order by d.title,v.version_number desc),'[]'::jsonb)
    into v_evidence from public.documents d join public.document_versions v
      on v.organization_id=d.organization_id and v.document_id=d.id
    left join (
      select distinct e.evidence_version_id from private.tenancy_deposit_entries e
      where e.organization_id=p_organization_id and e.tenancy_id=p_tenancy_id and e.kind='deduction'
    ) pinned on pinned.evidence_version_id=v.id
    where d.organization_id=p_organization_id and d.property_id=v_tenancy.property_id
      and d.document_type='deposit_evidence' and d.status='active' and v.upload_status='clean' and v.sha256_hex is not null
      and (d.tenancy_id is null or d.tenancy_id=p_tenancy_id)
      and (d.unit_id is null or d.unit_id=v_tenancy.unit_id)
      and not exists(select 1 from private.tenancy_deposit_evidence e
        where e.evidence_version_id=v.id and e.tenancy_id<>p_tenancy_id);
  end if;
  return v_result||jsonb_build_object('evidenceOptions',coalesce(v_evidence,'[]'::jsonb),
    'canUploadEvidence',v_can_manage and private.has_property_access(v_tenancy.property_id,'documents.manage'));
end;
$$;

commit;
