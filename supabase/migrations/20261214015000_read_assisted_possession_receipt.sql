begin;

-- Historical receipt lookup does not use the claim's current validation revision.
create function public.get_assisted_possession_receipt(
  p_organization_id uuid, p_import_job_id uuid, p_property_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if not private.has_property_access(p_property_id,'lease.manage') then return null; end if;

  return (
    select jsonb_build_object(
      'organizationId',a.organization_id,'importJobId',a.import_job_id,'propertyId',a.property_id,
      'stageActionId',a.id,'reviewId',a.review_id,'proofHash',a.proof_hash,'version',a.version,
      'state',a.state,'tenancies',cardinality(a.tenancy_ids),'recordedAt',a.recorded_at
    )
    from private.assisted_possession_actions a
    join public.import_jobs j on j.organization_id=a.organization_id and j.id=a.import_job_id
      and j.import_type='combined' and j.status='completed'
    join private.assisted_cutover_reviews r on r.organization_id=a.organization_id and r.assessment_id=a.assessment_id
      and r.id=a.review_id and r.proof_hash=a.proof_hash
    join private.assisted_validation_receipts v on v.organization_id=a.organization_id and v.assessment_id=a.assessment_id
      and v.id=r.validation_receipt_id and v.import_job_id=j.id
    where a.organization_id=p_organization_id and a.import_job_id=p_import_job_id and a.property_id=p_property_id
    order by a.version desc limit 1
  );
end;
$$;

revoke all on function public.get_assisted_possession_receipt(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_assisted_possession_receipt(uuid,uuid,uuid) to authenticated;

commit;
