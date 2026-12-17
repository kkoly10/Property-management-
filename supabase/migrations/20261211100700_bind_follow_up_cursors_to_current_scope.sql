begin;

-- A continuation belongs to the current authorized attention set and its
-- current sort position. Undated cases still have their own valid anchors.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.get_operational_attention_page(uuid,date,text,uuid)'::regprocedure);
  v_prior constant text := $source$    select p_after_kind is distinct from 'inspection_appointment' or exists (
      select 1 from scoped s where s.kind=p_after_kind and s.resource_id=p_after_resource_id and s.due_on=p_after_due_on
    ) as available$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Attention cursor validation does not match the canonical projection';
  end if;
  execute replace(v_definition,v_prior,
    $source$    select p_after_resource_id is null or exists (
      select 1 from scoped s where s.kind=p_after_kind and s.resource_id=p_after_resource_id
        and s.due_on is not distinct from p_after_due_on
    ) as available$source$);
end;
$migration$;

commit;
