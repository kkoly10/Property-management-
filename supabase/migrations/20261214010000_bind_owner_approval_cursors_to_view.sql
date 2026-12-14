begin;

-- A decision can move the owner’s last visible row from Pending to History.
-- Only a row in the current authorized view is a valid continuation anchor.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.get_owner_approval_page(text,uuid,integer)'::regprocedure);
  v_prior constant text := $source$    where r.id=p_after_id and private.is_owner_entity_for_property(r.owner_entity_id,r.property_id);$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Owner approval cursor does not match the canonical projection';
  end if;
  execute replace(v_definition,v_prior,
    $source$    where r.id=p_after_id and (r.status='pending')=(p_view='pending')
      and private.is_owner_entity_for_property(r.owner_entity_id,r.property_id);$source$);
end;
$migration$;

commit;
