begin;

create table private.condition_inspection_evidence (
  inspection_id uuid not null references private.tenancy_condition_inspections(id),
  evidence_version_id uuid not null references private.tenancy_deposit_evidence(evidence_version_id),
  evidence_sha256 text not null check (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  linked_by uuid not null references auth.users(id),
  linked_at timestamptz not null default now(),
  primary key (inspection_id,evidence_version_id)
);
alter table private.condition_inspection_evidence enable row level security;
revoke all on private.condition_inspection_evidence from public,anon,authenticated,service_role;

create function public.get_condition_inspection_evidence(p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid,p_query text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_inspection private.tenancy_condition_inspections%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_search text:=lower(left(trim(coalesce(p_query,'')),80));
begin
  perform private.enter_organization_context(p_organization_id);
  select * into v_inspection from private.tenancy_condition_inspections
    where id=p_inspection_id and organization_id=p_organization_id and tenancy_id=p_tenancy_id;
  if not found then raise exception using errcode='P0002',message='INSPECTION_NOT_FOUND'; end if;
  select * into strict v_tenancy from public.tenancies where id=p_tenancy_id and organization_id=p_organization_id;
  if not (private.has_property_access(v_tenancy.property_id,'lease.read') or private.has_property_access(v_tenancy.property_id,'lease.manage'))
    or not (private.has_property_access(v_tenancy.property_id,'documents.read') or private.has_property_access(v_tenancy.property_id,'documents.manage')) then
    raise exception using errcode='42501',message='INSPECTION_EVIDENCE_DENIED';
  end if;
  return (
    select jsonb_build_object(
      'canAttach',v_inspection.finalized_at is null and private.has_property_access(v_tenancy.property_id,'lease.manage')
        and private.has_property_access(v_tenancy.property_id,'documents.manage'),
      'attached',coalesce((
        select jsonb_agg(jsonb_build_object('documentId',d.id,'versionId',v.id,'title',d.title,'version',v.version_number,
          'available',d.status='active' and v.upload_status='clean' and lower(v.sha256_hex)=e.evidence_sha256) order by e.linked_at,v.id)
        from private.condition_inspection_evidence e
        join public.document_versions v on v.organization_id=p_organization_id and v.id=e.evidence_version_id
        join public.documents d on d.organization_id=v.organization_id and d.id=v.document_id
        where e.inspection_id=p_inspection_id
      ),'[]'::jsonb),
      'choices',coalesce((
        select jsonb_agg(jsonb_build_object('versionId',c.id,'title',c.title,'version',c.version_number)
          order by c.title,c.version_number desc,c.id)
        from (
          select v.id,d.title,v.version_number
          from public.documents d join public.document_versions v on v.organization_id=d.organization_id and v.document_id=d.id
          where v_inspection.finalized_at is null and d.organization_id=p_organization_id and d.property_id=v_tenancy.property_id
            and d.document_type='deposit_evidence' and d.status='active'
            and (d.unit_id is null or d.unit_id=v_tenancy.unit_id)
            and (d.tenancy_id is null or d.tenancy_id=p_tenancy_id)
            and v.upload_status='clean' and v.mime_type in ('application/pdf','image/jpeg','image/png')
            and strpos(lower(d.title),v_search)>0
            and not exists(select 1 from private.tenancy_deposit_evidence b where b.evidence_version_id=v.id and b.tenancy_id<>p_tenancy_id)
            and not exists(select 1 from private.condition_inspection_evidence e where e.evidence_version_id=v.id and e.inspection_id=p_inspection_id)
          order by d.title,v.version_number desc,v.id limit 30
        ) c
      ),'[]'::jsonb)
    )
  );
end;
$$;
revoke all on function public.get_condition_inspection_evidence(uuid,uuid,uuid,text) from public,anon,service_role;
grant execute on function public.get_condition_inspection_evidence(uuid,uuid,uuid,text) to authenticated;

create function public.attach_condition_inspection_evidence(p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid,p_version_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  v_inspection private.tenancy_condition_inspections%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_hash text;
  v_operation uuid:=gen_random_uuid();
begin
  perform private.enter_organization_context(p_organization_id);
  perform private.lock_authority_write('staff',p_organization_id);
  select * into v_tenancy from public.tenancies where id=p_tenancy_id and organization_id=p_organization_id
    and private.has_property_access(property_id,'lease.manage') and private.has_property_access(property_id,'documents.manage');
  if not found then raise exception using errcode='42501',message='INSPECTION_EVIDENCE_DENIED'; end if;
  -- Serialize against the existing draft/finalization command.
  perform pg_advisory_xact_lock(hashtextextended('tenancy-condition-inspection:'||p_inspection_id::text,0));
  select * into v_inspection from private.tenancy_condition_inspections where id=p_inspection_id
    and organization_id=p_organization_id and tenancy_id=p_tenancy_id;
  if not found then raise exception using errcode='P0002',message='INSPECTION_NOT_FOUND'; end if;
  if exists(select 1 from private.condition_inspection_evidence where inspection_id=p_inspection_id and evidence_version_id=p_version_id)
    then return; end if;
  if v_inspection.finalized_at is not null then raise exception using errcode='23514',message='INSPECTION_FINALIZED'; end if;
  if (select count(*) from private.condition_inspection_evidence where inspection_id=p_inspection_id)>=12 then
    raise exception using errcode='23514',message='INSPECTION_EVIDENCE_LIMIT';
  end if;

  select lower(v.sha256_hex) into v_hash from public.document_versions v join public.documents d
    on d.organization_id=v.organization_id and d.id=v.document_id
  where v.organization_id=p_organization_id and v.id=p_version_id and v.upload_status='clean'
    and v.mime_type in ('application/pdf','image/jpeg','image/png') and d.status='active'
    and d.document_type='deposit_evidence' and d.property_id=v_tenancy.property_id
    and (d.unit_id is null or d.unit_id=v_tenancy.unit_id)
    and (d.tenancy_id is null or d.tenancy_id=p_tenancy_id)
  for share of d,v;
  if not found then raise exception using errcode='P0002',message='INSPECTION_EVIDENCE_UNAVAILABLE'; end if;

  insert into private.tenancy_deposit_evidence(evidence_version_id,organization_id,tenancy_id)
    values(p_version_id,p_organization_id,p_tenancy_id) on conflict do nothing;
  if not exists(select 1 from private.tenancy_deposit_evidence where evidence_version_id=p_version_id
    and organization_id=p_organization_id and tenancy_id=p_tenancy_id) then
    raise exception using errcode='42501',message='INSPECTION_EVIDENCE_DENIED';
  end if;
  insert into private.condition_inspection_evidence(inspection_id,evidence_version_id,evidence_sha256,linked_by)
    values(p_inspection_id,p_version_id,v_hash,auth.uid());
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,auth.uid(),'user','condition_inspection.evidence_attached','tenancy_condition_inspection',p_inspection_id,
      v_operation,jsonb_build_object('versionId',p_version_id,'tenancyId',p_tenancy_id,'sha256',v_hash));
end;
$$;
revoke all on function public.attach_condition_inspection_evidence(uuid,uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.attach_condition_inspection_evidence(uuid,uuid,uuid,uuid) to authenticated;
commit;
