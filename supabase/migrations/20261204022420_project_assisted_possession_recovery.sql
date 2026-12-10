begin;

-- Add the exact source document to the owner projection without altering the
-- canonical cutover proof, its hash, or existing recorded review receipts.
create or replace function public.get_assisted_cutover_review(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_claim private.assisted_workspace_claims%rowtype;
  v_current jsonb;
  v_saved private.assisted_cutover_reviews%rowtype;
  v_open boolean;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  select * into v_claim from private.assisted_workspace_claims c where c.organization_id=p_organization_id;
  if not found then return jsonb_build_object('proof',null,'latestReview',null); end if;

  select a.status='validation_handoff' and a.expires_at>now() and o.status in ('trial','active') into v_open
    from private.enterprise_assessments a join public.organizations o on o.id=p_organization_id
    where a.id=v_claim.assessment_id;
  if v_open then
    with proof as materialized (select private.assisted_cutover_proof(p_organization_id,v_claim.assessment_id) as data)
    select proof.data||jsonb_build_object('sourceDocumentId',j.source_document_id) into v_current
    from proof join public.import_jobs j on j.organization_id=p_organization_id and j.id=(proof.data->>'importJobId')::uuid
      and j.source_document_version_id=(proof.data->>'sourceVersionId')::uuid;
  end if;
  select * into v_saved from private.assisted_cutover_reviews r
    where r.assessment_id=v_claim.assessment_id and r.organization_id=p_organization_id
    order by r.recorded_at desc,r.id desc limit 1;
  return jsonb_build_object('proof',v_current,'latestReview',case when v_saved.id is not null then jsonb_build_object(
    'reviewId',v_saved.id,'recordedAt',v_saved.recorded_at,'proofHash',v_saved.proof_hash,
    'current',coalesce(v_current->>'proofHash'=v_saved.proof_hash,false)) end);
end;
$$;

create function public.get_assisted_possession_property_detail(
  p_organization_id uuid,p_import_job_id uuid,p_property_id uuid,p_after_tenancy_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_limit integer:=greatest(1,least(coalesce(p_limit,25),25));
  v_after_unit text;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if not exists (select 1 from public.properties p where p.organization_id=p_organization_id and p.id=p_property_id)
    or not private.has_property_access(p_property_id,'lease.manage') or not exists (
    select 1 from private.assisted_workspace_claims c join private.assisted_validation_receipts r
      on r.assessment_id=c.assessment_id and r.organization_id=c.organization_id and r.revision=c.revision
    where c.organization_id=p_organization_id and r.import_job_id=p_import_job_id
  ) then return null; end if;

  if p_after_tenancy_id is not null then
    select u.unit_code into v_after_unit from private.assisted_possession_cohort(p_organization_id,p_import_job_id) c
      join public.units u on u.organization_id=p_organization_id and u.id=c.unit_id and u.property_id=c.property_id
      where c.property_id=p_property_id and c.tenancy_id=p_after_tenancy_id;
    if not found then raise exception using errcode='22023',message='ASSISTED_POSSESSION_CURSOR_UNAVAILABLE'; end if;
  end if;

  return (
    with candidates as materialized (
      select c.tenancy_id,u.unit_code,t.status,t.possession_start,t.assisted_possession_stage,c.pinned_clean,
        coalesce(m.state,'unplanned') as handover
      from private.assisted_possession_cohort(p_organization_id,p_import_job_id) c
      join public.units u on u.organization_id=p_organization_id and u.id=c.unit_id and u.property_id=c.property_id
      join public.tenancies t on t.organization_id=p_organization_id and t.property_id=c.property_id and t.id=c.tenancy_id
      left join private.tenancy_move_in m on m.organization_id=t.organization_id and m.tenancy_id=t.id
      where c.property_id=p_property_id and (p_after_tenancy_id is null or (u.unit_code,c.tenancy_id)>(v_after_unit,p_after_tenancy_id))
      order by u.unit_code,c.tenancy_id limit v_limit+1
    ), page as (
      select * from candidates order by unit_code,tenancy_id limit v_limit
    )
    select jsonb_build_object('organizationId',p_organization_id,'importJobId',p_import_job_id,'propertyId',p_property_id,
      'items',coalesce((select jsonb_agg(jsonb_build_object('tenancyId',tenancy_id,'unitCode',unit_code,'status',status,
        'startsOn',possession_start,'stage',assisted_possession_stage,'cleanAgreement',pinned_clean,'handover',handover)
        order by unit_code,tenancy_id) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>v_limit
        then (select tenancy_id from page order by unit_code desc,tenancy_id desc limit 1) end)
  );
end;
$$;
revoke all on function public.get_assisted_possession_property_detail(uuid,uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_assisted_possession_property_detail(uuid,uuid,uuid,uuid,integer) to authenticated;

commit;
