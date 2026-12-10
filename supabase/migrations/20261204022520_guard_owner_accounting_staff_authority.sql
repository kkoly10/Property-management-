begin;

-- After the initial scope and property check, serialize with changes to staff
-- authority before a receipt or accounting book can be changed.
do $migration$
declare
  v_command record;
  v_definition text;
  v_fence text;
begin
  for v_command in select * from (values
    ('public.record_owner_remittance(uuid,uuid,uuid,uuid,bigint,character,date,text,uuid,text)'::regprocedure,
      E'  select * into v_book\n  from public.accounting_books b', 'OWNER_REMITTANCE_SCOPE_DENIED'),
    ('public.finalize_owner_statement(uuid,uuid,uuid,uuid,date,date,text,text,text)'::regprocedure,
      '  v_actor_scope := ''user:''||v_actor_id::text;', 'OWNER_STATEMENT_SCOPE_DENIED')
  ) as commands(signature,anchor,scope_error)
  loop
    v_definition:=pg_get_functiondef(v_command.signature);
    if length(v_definition)-length(replace(v_definition,v_command.anchor,''))<>length(v_command.anchor) then
      raise exception 'Owner accounting authority patch could not match %',v_command.signature;
    end if;
    v_fence:=format($authority$  perform private.lock_authority_write('staff',p_organization_id);
  if not private.has_property_access(p_property_id,'owner.manage')
     or not private.has_property_access(p_property_id,'finance.manage') then
    raise exception using errcode='42501',message=%L;
  end if;

$authority$,v_command.scope_error);
    execute replace(v_definition,v_command.anchor,v_fence||v_command.anchor);
  end loop;
end;
$migration$;

commit;
