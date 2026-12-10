begin;

create function public.get_workspace_archive_review_history(
  p_organization_id uuid,p_before_review_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_before timestamptz;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_ARCHIVE_REVIEW_HISTORY_PAGE';
  end if;
  if p_before_review_id is not null then
    select r.recorded_at into v_before from private.workspace_archive_reviews r
    where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.id=p_before_review_id;
    if not found then raise exception using errcode='22023',message='ARCHIVE_REVIEW_HISTORY_CURSOR_UNAVAILABLE'; end if;
  end if;

  return (
    with candidates as materialized (
      select r.id,r.recorded_at,private.workspace_archive_review_receipt(r) as receipt
      from private.workspace_archive_reviews r
      where r.organization_id=p_organization_id and r.actor_user_id=v_actor
        and (p_before_review_id is null or (r.recorded_at,r.id)<(v_before,p_before_review_id))
      order by r.recorded_at desc,r.id desc limit p_limit+1
    ), page as (
      select * from candidates order by recorded_at desc,id desc limit p_limit
    )
    select jsonb_build_object('organizationId',p_organization_id,
      'context',private.workspace_archive_review_context(p_organization_id),
      'items',coalesce((select jsonb_agg(receipt order by recorded_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>p_limit then (select id from page order by recorded_at,id limit 1) end)
  );
end;
$$;
revoke all on function public.get_workspace_archive_review_history(uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_archive_review_history(uuid,uuid,integer) to authenticated;

commit;
