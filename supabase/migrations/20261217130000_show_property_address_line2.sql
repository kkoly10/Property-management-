begin;

-- The property header showed the street line and the city but dropped address line 2 (a suite or a
-- building), which the operator can now edit. Add it to the workspace projection and change nothing else.
-- Patched in place like 20261211100500, so later changes to the projection are kept as they are.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_operator_property_workspace(uuid,uuid,uuid,text,uuid,integer)'::regprocedure);
  v_line1 constant text:=$line1$'addressLine1',v_property.address_line1,$line1$;
begin
  if length(v_definition)-length(replace(v_definition,v_line1,''))<>length(v_line1) then
    raise exception 'Property address could not match the existing property workspace projection';
  end if;
  v_definition:=replace(v_definition,v_line1,$line1$'addressLine1',v_property.address_line1,'addressLine2',v_property.address_line2,$line1$);
  -- create or replace keeps the function's owner, authorization and existing grants.
  execute v_definition;
end;
$migration$;

commit;
