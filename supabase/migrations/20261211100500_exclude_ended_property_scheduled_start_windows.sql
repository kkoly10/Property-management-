begin;

do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_operator_property_workspace(uuid,uuid,uuid,text,uuid,integer)'::regprocedure);
  v_episode constant text:=$episode$t.status,t.possession_start,t.updated_at,$episode$;
  v_start constant text:=$start$min(e.possession_start) filter (where e.status='scheduled' and not e.confirmed) as scheduled_start$start$;
  v_dates constant text:=$dates$'possessionStart',e.possession_start,'handoverState',e.handover_state$dates$;
begin
  if length(v_definition)-length(replace(v_definition,v_episode,''))<>length(v_episode)
    or length(v_definition)-length(replace(v_definition,v_start,''))<>length(v_start)
    or length(v_definition)-length(replace(v_definition,v_dates,''))<>length(v_dates) then
    raise exception 'Property reservation windows could not match the existing property projection';
  end if;
  v_definition:=replace(v_definition,v_episode,$episode$t.status,t.possession_start,t.possession_end,t.updated_at,$episode$);
  v_definition:=replace(v_definition,v_start,$start$min(e.possession_start) filter (where e.status='scheduled' and not e.confirmed
          and (e.possession_end is null or e.possession_end>=v_today)) as scheduled_start$start$);
  v_definition:=replace(v_definition,v_dates,$dates$'possessionStart',e.possession_start,'possessionEnd',e.possession_end,'handoverState',e.handover_state$dates$);
  -- Keep the scheduled collection, handover counts, controls and existing grants.
  execute v_definition;
end;
$migration$;

commit;
