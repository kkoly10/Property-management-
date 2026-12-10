begin;

create function public.get_workspace_archive_review_candidate(p_organization_id uuid,p_export_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_context jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_export_id is null then
    raise exception using errcode='22023',message='INVALID_WORKSPACE_ARCHIVE_REFERENCE';
  end if;
  v_context:=private.workspace_archive_review_context(p_organization_id);
  return jsonb_build_object('organizationId',p_organization_id,'context',v_context,'candidate',(
    select jsonb_build_object('generationAuditId',c.generation_audit_id,'exportId',c.export_id,
      'recordCount',c.record_count,'originalCount',c.original_count,
      'originalsRequested',c.originals_requested,'generatedAt',c.generated_at)
    from private.workspace_archive_review_candidates(p_organization_id,v_actor,v_context) c
    where c.export_id=p_export_id and not exists (
      select 1 from private.workspace_archive_reviews r
      where r.organization_id=p_organization_id and r.generation_audit_id=c.generation_audit_id
    )
    order by c.generated_at desc,c.generation_audit_id desc limit 1
  ));
end;
$$;

revoke all on function public.get_workspace_archive_review_candidate(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_archive_review_candidate(uuid,uuid) to authenticated;

commit;
