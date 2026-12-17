begin;

-- Use the existing staff-authority fence before unit/application locks.
-- Admission guards for workspace closure keep their existing order.
create function private.lock_professional_lease_authority(p_organization_id uuid,p_unit_id uuid)
returns void language plpgsql set search_path='' as $$
begin
  if exists(select 1 from public.organizations o
    where o.id=p_organization_id and o.customer_path='property_manager') then
    -- Check the exact scope before letting a caller claim a workspace lock,
    -- then check it again after any concurrent staff change commits.
    perform private.require_rental_application_lease_scope(p_organization_id,p_unit_id);
    perform private.lock_authority_write('staff',p_organization_id);
    perform private.require_rental_application_lease_scope(p_organization_id,p_unit_id);
  end if;
end;
$$;
revoke all on function private.lock_professional_lease_authority(uuid,uuid) from public,anon,authenticated,service_role;

-- Keep the existing command bodies, receipts, grants and ownership checks.
do $migration$
declare
  v_patch record;
  v_definition text;
  v_insert text;
begin
  for v_patch in select * from (values
    ('public.prepare_rental_application_lease(uuid,uuid,integer,uuid)'::regprocedure,
      '  perform 1 from public.units u where u.id=v_unit_id and u.organization_id=p_organization_id for update;',
      'v_unit_id'),
    ('public.save_homeowner_lease_episode(uuid,uuid,uuid,integer,jsonb,uuid)'::regprocedure,
      '  perform 1 from public.units where id=p_unit_id and organization_id=p_organization_id for update;',
      'p_unit_id'),
    ('public.take_over_professional_application_preparation(uuid,uuid,integer,uuid)'::regprocedure,
      '  perform 1 from public.units u where u.organization_id=p_organization_id and u.id=v_app.unit_id for update;',
      'v_app.unit_id'),
    ('public.send_rental_application_agreement(uuid,uuid,uuid,integer,integer,uuid,uuid,integer,boolean,boolean)'::regprocedure,
      '  select * into strict v_unit from public.units u where u.id=v_setup.unit_id and u.organization_id=p_organization_id for update;',
      'v_setup.unit_id')
  ) as patches(command,anchor,unit_argument)
  loop
    v_definition:=pg_get_functiondef(v_patch.command);
    if length(v_definition)-length(replace(v_definition,v_patch.anchor,''))<>length(v_patch.anchor) then
      raise exception 'Professional lease authority patch could not match %',v_patch.command;
    end if;
    v_insert:=format('  perform private.lock_professional_lease_authority(p_organization_id,%s);%s',
      v_patch.unit_argument,E'\n');
    execute replace(v_definition,v_patch.anchor,v_insert||v_patch.anchor);
  end loop;
end;
$migration$;

commit;
