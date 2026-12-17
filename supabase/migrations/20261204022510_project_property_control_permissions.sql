begin;

do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_operator_property_workspace(uuid,uuid,uuid,text,uuid,integer)'::regprocedure);
  v_anchor constant text:=$fields$'unitCount',(select count(*) from scoped_units u where u.operational_status<>'retired')$fields$;
  v_controls constant text:=$fields$,
        'canManageProperty',private.has_property_access(p_property_id,'property.manage'),
        'canManageLeases',private.has_property_access(p_property_id,'lease.manage')$fields$;
begin
  if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
    raise exception 'Property control permissions could not match the existing property projection';
  end if;
  -- Keep the public function identity, grants and complete authorized collection projection.
  execute replace(v_definition,v_anchor,v_anchor||v_controls);
end;
$migration$;

commit;
