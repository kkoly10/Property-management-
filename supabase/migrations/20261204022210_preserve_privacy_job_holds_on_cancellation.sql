begin;

-- A request can end while its data remains held. The request lock is already
-- held here. Use the same case-then-jobs lock order as the operator outcome.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.cancel_privacy_request(uuid,integer,text,text)'::regprocedure);
  v_terminal text:=E'  if v_request.status in (''fulfilled'',''partially_fulfilled'',''denied'',''canceled'') then\n    raise exception using errcode=''23514'',message=''PRIVACY_REQUEST_NOT_CANCELABLE'';\n  end if;';
  v_previous_jobs text:='    and status in (''queued'',''processing'',''blocked_by_hold'');';
  v_guard text:=E'\n\n  perform 1 from private.privacy_request_jobs j where j.privacy_request_id=p_privacy_request_id\n    order by j.id for update;\n  if exists (select 1 from private.privacy_request_jobs j where j.privacy_request_id=p_privacy_request_id and j.status=''processing'') then\n    raise exception using errcode=''23514'',message=''PRIVACY_COMMAND_IN_PROGRESS'';\n  end if;';
begin
  if length(v_definition)-length(replace(v_definition,v_terminal,''))<>length(v_terminal)
    or length(v_definition)-length(replace(v_definition,v_previous_jobs,''))<>length(v_previous_jobs) then
    raise exception 'Privacy cancellation hold preservation could not match the canonical command';
  end if;
  execute replace(replace(v_definition,v_terminal,v_terminal||v_guard),v_previous_jobs,'    and status=''queued'';');
end;
$migration$;

commit;
