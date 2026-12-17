begin;

do $migration$
declare
  v_definition text:=pg_get_functiondef('public.complete_inventory_setup(uuid,text,integer,uuid,jsonb,text)'::regprocedure);
  v_previous constant text:=$old$p_first_action not in ('existing_renter','find_renter')$old$;
  v_current constant text:=$new$p_first_action not in ('existing_renter','find_renter','later')$new$;
  v_previous_filter constant text:=$old$d.receipt->>'firstAction'='find_renter'$old$;
  v_current_filter constant text:=$new$d.receipt->>'firstAction' in ('find_renter','later')$new$;
begin
  if length(v_definition)-length(replace(v_definition,v_previous,''))<>length(v_previous) then
    raise exception 'The inventory setup first-action validation did not match the expected source';
  end if;
  -- The existing rental-only check, request hash and committed receipt already bind this choice.
  execute replace(v_definition,v_previous,v_current);
  v_definition:=pg_get_functiondef('public.get_rental_setup_first_action(uuid,uuid)'::regprocedure);
  if length(v_definition)-length(replace(v_definition,v_previous_filter,''))<>length(v_previous_filter) then
    raise exception 'The published listing filter did not match the expected source';
  end if;
  execute replace(v_definition,v_previous_filter,v_current_filter);
end;
$migration$;

commit;
