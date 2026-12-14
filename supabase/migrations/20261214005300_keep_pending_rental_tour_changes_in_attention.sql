begin;

-- A chat acknowledgement leaves a proposed replacement time undecided.
-- Keep that decision visible while the current appointment can still be changed.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.get_operational_attention_page(uuid,date,text,uuid)'::regprocedure);
  v_prior constant text := $source$          -- Verification opens a scheduling decision even before either party sends a message.
          exists (select 1 from public.rental_tour_requests t
            where t.organization_id=s.organization_id and t.property_id=s.property_id
              and t.id=s.resource_id and t.status='requested')$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Tour scheduling attention does not match the canonical projection';
  end if;
  execute replace(v_definition,v_prior,
    $source$          exists (select 1 from public.rental_tour_requests t
            where t.organization_id=s.organization_id and t.property_id=s.property_id and t.id=s.resource_id
              and (t.status='requested' or (t.status='confirmed' and t.renter_change_pending
                and t.confirmed_start_at>statement_timestamp())))$source$);
end;
$migration$;

commit;
