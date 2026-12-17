begin;

create index import_jobs_register_page_idx on public.import_jobs(organization_id,created_at desc,id desc);

create function public.get_operator_import_job_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_limit integer
)
returns jsonb language sql security invoker set search_path=''
begin atomic
  select private.enter_import_source_context(p_organization_id,p_after_id,null,p_limit);

  with totals as (
    select count(*) as total,
      count(*) filter (where status='completed') as completed,
      count(*) filter (where status in ('mapping','failed')) as attention
    from public.import_jobs where organization_id=p_organization_id
  ), matching as not materialized (
    select id,organization_id,source_document_id,status,created_at,summary->'totals' as row_totals
    from public.import_jobs where organization_id=p_organization_id and (
      p_view='all' or (p_view='completed' and status='completed') or (p_view='attention' and status in ('mapping','failed'))
    )
  ), anchor as (
    select id,created_at from matching where id=p_after_id
  ), page_candidates as (
    select * from matching
    where p_after_id is null or (created_at,id)<(select created_at,id from anchor)
    order by created_at desc,id desc limit p_limit+1
  ), page as (
    select * from page_candidates order by created_at desc,id desc limit p_limit
  )
  select jsonb_build_object(
    'summary',(select to_jsonb(totals) from totals),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'id',j.id,'status',j.status,'sourceTitle',d.title,'totals',jsonb_build_object(
        'rows',j.row_totals->'rows','creates',j.row_totals->'creates','errors',j.row_totals->'errors'
      )
    ) order by j.created_at desc,j.id desc) from page j
      left join public.documents d on d.organization_id=j.organization_id and d.id=j.source_document_id and d.property_id is null
    ),'[]'::jsonb),
    'nextId',case when (select count(*) from page_candidates)>p_limit
      then (select id from page order by created_at,id limit 1) end,
    'invalidCursor',p_after_id is not null and not exists(select 1 from anchor)
  );
end;

revoke all on function public.get_operator_import_job_page(uuid,text,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_import_job_page(uuid,text,uuid,integer) to authenticated;

commit;
