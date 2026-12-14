begin;

create function public.get_workspace_archive_review_readiness(p_organization_id uuid,p_review_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  return (
    select jsonb_build_object(
      'organizationId',r.organization_id,'reviewId',r.id,'exportId',r.export_id,'manifestSha256',r.manifest_sha256,
      'caseId',r.case_id,'caseVersion',r.case_version,'intakeVersion',r.intake_version,'readiness',c.readiness
    )
    from private.workspace_archive_reviews r
    join private.organization_closure_actions c on c.organization_id=r.organization_id
      and c.case_id=r.case_id and c.case_version=r.case_version and c.status='reviewed'
    where r.organization_id=p_organization_id and r.actor_user_id=(select auth.uid()) and r.id=p_review_id
  );
end;
$$;
revoke all on function public.get_workspace_archive_review_readiness(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_archive_review_readiness(uuid,uuid) to authenticated;

commit;
