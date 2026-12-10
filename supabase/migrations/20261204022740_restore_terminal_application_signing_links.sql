begin;

-- Reuse the exact actor-bound application setup check for every replaced request.
do $$
declare
  v_definition text := pg_get_functiondef('public.get_rental_agreement_invitation_delivery(uuid,uuid)'::regprocedure);
  v_expired constant text := $expired$if v_agreement.status='open' and v_agreement.expires_at<=statement_timestamp() then$expired$;
  v_terminal constant text := $terminal$if v_agreement.status in ('declined','void')
    or (v_agreement.status='open' and v_agreement.expires_at<=statement_timestamp()) then$terminal$;
begin
  if length(v_definition)-length(replace(v_definition,v_expired,''))<>length(v_expired) then
    raise exception 'AGREEMENT_INVITATION_RECOVERY_BRANCH_CHANGED';
  end if;
  execute replace(v_definition,v_expired,v_terminal);
end;
$$;

commit;
