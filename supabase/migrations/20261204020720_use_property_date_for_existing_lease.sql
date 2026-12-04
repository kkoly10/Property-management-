begin;

-- Apply the same property date already used for the occupancy status. Keep the
-- existing RPC, permissions, signed evidence, validation and posting semantics.
do $$
declare
  v_definition text := pg_get_functiondef(
    'public.activate_existing_lease(uuid,uuid,uuid,jsonb,jsonb,bigint,date,text)'::regprocedure
  );
  v_end_guard text := 'v_end_date<current_date';
  v_opening_date text := $match$'opening_balance',current_date,'tenancy'$match$;
  v_property_date text := '(now() at time zone v_property.time_zone)::date';
begin
  if strpos(v_definition,v_end_guard)=0 or strpos(v_definition,v_opening_date)=0 then
    raise exception 'Existing lease property-date patch could not find its expected command body';
  end if;
  execute replace(
    replace(v_definition,v_end_guard,'v_end_date<'||v_property_date),
    v_opening_date,format('''opening_balance'',%s,''tenancy''',v_property_date)
  );
end;
$$;

commit;
