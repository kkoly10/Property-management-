begin;

alter table private.workspace_work_admission add column is_closed boolean not null default false;
update private.workspace_work_admission a set is_closed=true
  from public.organizations o where o.id=a.organization_id and o.status='closed';

create or replace function private.sync_workspace_work_admission()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into private.workspace_work_admission(organization_id,allows_new_work,is_closed)
  values(new.id,new.status not in ('closing','closed'),new.status='closed')
  on conflict(organization_id) do update set allows_new_work=excluded.allows_new_work,is_closed=excluded.is_closed;
  return new;
end;
$$;

-- Closing and closed share an intake flag. Their transition must still version
-- the marker so a stale repeatable-read assignment cannot observe old authority.
create or replace trigger sync_workspace_work_admission_status
  before update of status on public.organizations for each row
  when (old.status is distinct from new.status
    and (old.status in ('closing','closed') or new.status in ('closing','closed')))
  execute function private.sync_workspace_work_admission();

create or replace function private.protect_maintenance_request_disposition()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  v_status public.maintenance_status;
  v_is_closed boolean;
begin
  update public.maintenance_requests set updated_at=now()
    where organization_id=new.organization_id and id=new.maintenance_request_id
    returning status into v_status;
  if exists(select 1 from private.maintenance_request_dispositions d
    where d.organization_id=new.organization_id and d.request_id=new.maintenance_request_id) then
    raise exception using errcode='23514',message='MAINTENANCE_REQUEST_NOT_ELIGIBLE';
  end if;

  -- A replacement order on a terminal case creates fresh work. Existing active
  -- requests retain their repair and safety paths, including during closing.
  if v_status in ('canceled','closed') then
    select a.is_closed into v_is_closed from private.workspace_work_admission a
      where a.organization_id=new.organization_id for share;
    if not found or v_is_closed then
      raise exception using errcode='23514',message='WORKSPACE_NEW_WORK_UNAVAILABLE';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.get_operator_maintenance_detail(p_organization_id uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  return jsonb_build_object('items',coalesce((
    select jsonb_build_array(private.operator_maintenance_item(mr.id)
      || case when mr.status='canceled' then jsonb_build_object('canAssignWorkOrder',
        private.has_property_access(mr.property_id,'maintenance.manage') and exists (
          select 1 from private.workspace_work_admission a where a.organization_id=mr.organization_id and not a.is_closed
        )) else '{}'::jsonb end)
    from public.maintenance_requests mr
    where mr.id=p_request_id and mr.organization_id=p_organization_id
      and (private.has_property_access(mr.property_id,'maintenance.read')
        or private.has_property_access(mr.property_id,'maintenance.manage'))
  ),'[]'::jsonb));
end;
$$;

commit;
