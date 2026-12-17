begin;

create function public.get_assisted_possession_property_page(
  p_organization_id uuid,p_import_job_id uuid,p_validation_receipt_id uuid,
  p_after_property_id uuid,p_selected_property_id uuid,p_limit integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_limit integer:=greatest(1,least(coalesce(p_limit,25),25));
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if not exists (
    select 1 from private.assisted_workspace_claims c join private.assisted_validation_receipts r
      on r.assessment_id=c.assessment_id and r.organization_id=c.organization_id and r.revision=c.revision
    where c.organization_id=p_organization_id and r.import_job_id=p_import_job_id and r.id=p_validation_receipt_id
  ) then return null; end if;

  return (
    with cohort as materialized (
      select * from private.assisted_possession_cohort(p_organization_id,p_import_job_id)
    ), properties as materialized (
      select distinct c.property_id,c.property_name from cohort c
    ), anchor as (
      select a.property_id,lower(a.property_name) as name from properties a where a.property_id=p_after_property_id
    ), candidates as materialized (
      select p.* from properties p
      where p_after_property_id is null or exists (
        select 1 from anchor a where (lower(p.property_name),p.property_id)>(a.name,a.property_id)
      )
      order by lower(p.property_name),p.property_id limit v_limit+1
    ), page as materialized (
      select * from candidates order by lower(property_name),property_id limit v_limit
    ), visible as (
      select p.property_id,p.property_name,true as on_page from page p
      union all
      select p.property_id,p.property_name,false from properties p
      where p.property_id=p_selected_property_id and (p_after_property_id is null or exists (select 1 from anchor))
        and not exists (select 1 from page v where v.property_id=p.property_id)
    ), counts as (
      select c.property_id,count(*) as total,count(*) filter(where c.scheduled) as scheduled,
        count(*) filter(where c.pinned_clean) as pinned
      from cohort c join visible v on v.property_id=c.property_id group by c.property_id
    ), stages as materialized (
      select v.property_id,v.property_name,v.on_page,jsonb_build_object('propertyId',v.property_id,'propertyName',v.property_name,
        'tenancies',c.total,'scheduled',c.scheduled,'cleanAgreements',c.pinned,'version',coalesce(a.version,0),
        'state',a.state,'recordedAt',a.recorded_at) as item
      from visible v join counts c on c.property_id=v.property_id
      left join lateral (
        select x.version,x.state,x.recorded_at from private.assisted_possession_actions x
        where x.organization_id=p_organization_id and x.import_job_id=p_import_job_id and x.property_id=v.property_id
        order by x.version desc limit 1
      ) a on true
    )
    select jsonb_build_object('organizationId',p_organization_id,'importJobId',p_import_job_id,
      'validationReceiptId',p_validation_receipt_id,'invalidCursor',p_after_property_id is not null and not exists (select 1 from anchor),
      'items',coalesce((select jsonb_agg(s.item order by lower(s.property_name),s.property_id) from stages s where s.on_page),'[]'::jsonb),
      'selected',(select s.item from stages s where s.property_id=p_selected_property_id),
      'nextId',case when (select count(*) from candidates)>v_limit
        then (select property_id from page order by lower(property_name) desc,property_id desc limit 1) end)
  );
end;
$$;

revoke all on function public.get_assisted_possession_property_page(uuid,uuid,uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_assisted_possession_property_page(uuid,uuid,uuid,uuid,uuid,integer) to authenticated;

commit;
