begin;

create index privacy_requests_workspace_history_idx
  on public.privacy_requests (organization_id,created_at desc,id desc);

create index privacy_request_jobs_workspace_hold_lookup_idx
  on private.privacy_request_jobs (privacy_request_id) where status='blocked_by_hold';

create function public.get_workspace_privacy_case_page(
  p_organization_id uuid,p_queue text,p_before_request_id uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_can_review boolean;
  v_response jsonb;
begin
  if p_queue is null or p_queue not in ('all','open','holds') then
    raise exception using errcode='22023',message='PRIVACY_REQUEST_VIEW_INVALID';
  end if;
  if private.active_organization_id() is not null
      and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  v_can_review:=private.has_unscoped_org_permission(p_organization_id,'organization.manage');

  with visible as materialized (
    select r.id,r.created_at,r.requester_user_id=v_actor as is_requester,
      r.status not in ('fulfilled','partially_fulfilled','denied','canceled') as is_open,
      exists (select 1 from private.privacy_request_jobs j
        where j.privacy_request_id=r.id and j.status='blocked_by_hold') as is_held
    from public.privacy_requests r
    where r.organization_id=p_organization_id and (r.requester_user_id=v_actor or v_can_review)
  ), anchor as (
    select v.created_at,v.id from visible v where v.id=p_before_request_id
  ), lookahead as (
    select v.* from visible v
    where (p_queue='all' or (p_queue='open' and v.is_open) or (p_queue='holds' and v.is_held))
      and (p_before_request_id is null or exists (
        select 1 from anchor a where (v.created_at,v.id)<(a.created_at,a.id)
      ))
    order by v.created_at desc,v.id desc limit 31
  ), page as (
    select * from lookahead order by created_at desc,id desc limit 30
  )
  select jsonb_build_object(
    'authenticatorLevel',coalesce(auth.jwt()->>'aal','aal1'),
    'canRecordOutcomes',v_can_review,
    'organizations',coalesce((
      select jsonb_agg(jsonb_build_object(
        'organizationId',o.id,'organizationName',o.display_name,'countryCode',o.headquarters_country_code
      )) from public.organizations o where o.id=p_organization_id and o.status not in ('closing','closed')
    ),'[]'::jsonb),
    'summary',(select jsonb_build_object('all',count(*),'open',count(*) filter (where v.is_open),
        'holds',count(*) filter (where v.is_held)) from visible v),
    'items',coalesce((
      select jsonb_agg(private.privacy_request_workspace_item(r) ||
        jsonb_build_object('canCancel',p.is_requester and p.is_open) order by p.created_at desc,p.id desc)
      from page p join public.privacy_requests r on r.id=p.id
    ),'[]'::jsonb),
    'nextCursor',case when (select count(*) from lookahead)>30
      then (select id from page order by created_at,id limit 1) end
  ) into v_response;
  return v_response;
end;
$$;

revoke all on function public.get_workspace_privacy_case_page(uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_privacy_case_page(uuid,text,uuid) to authenticated;

commit;
