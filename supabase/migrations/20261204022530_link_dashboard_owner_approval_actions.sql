begin;

do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_operator_command_center(uuid,uuid,uuid,date,date)'::regprocedure);
  v_anchor text;
  v_replacement text;
begin
  for v_anchor,v_replacement in
    values
      ($before$  with
  finance_currencies as ($before$,
       $after$  with
  approval_action_properties as materialized (
    select scope.property_id from unnest(v_owner_property_ids) scope(property_id)
    where private.has_property_access(scope.property_id,'maintenance.manage')
      or private.has_property_access(scope.property_id,'owner.manage')
  ),
  finance_currencies as ($after$),
      ($before$oar.requested_at,oar.property_id,oar.currency_code,oar.amount_minor,
      concat('/app/maintenance/',wo.maintenance_request_id)$before$,
       $after$oar.requested_at,oar.property_id,oar.currency_code,oar.amount_minor,
      case when oar.property_id in (select property_id from approval_action_properties)
        then concat('/app/owner-approvals/',oar.id) end$after$),
      ($before$oar.property_id,p.name,concat('/app/maintenance/',wo.maintenance_request_id)$before$,
       $after$oar.property_id,p.name,
      case when oar.property_id in (select property_id from approval_action_properties)
        then concat('/app/owner-approvals/',oar.id) end$after$),
      ($before$'owners',cardinality(v_owner_property_ids)>0$before$,
       $after$'owners',cardinality(v_owner_property_ids)>0,
      'ownerApprovalQueue',exists(select 1 from approval_action_properties)$after$)
  loop
    if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
      raise exception 'Dashboard approval action could not match the existing projection: %',v_anchor;
    end if;
    v_definition:=replace(v_definition,v_anchor,v_replacement);
  end loop;
  execute v_definition;
end;
$migration$;

commit;
