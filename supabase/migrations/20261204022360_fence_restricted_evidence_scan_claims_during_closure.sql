begin;

-- Share the exact workspace's admission lock through the claim transaction.
-- A busy marker is skipped within the existing ordered selection, leaving
-- another workspace eligible for the same slot. The global cap stays upstream.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.claim_rental_evidence_scan_batch(uuid,integer,uuid)'::regprocedure);
  v_workspace text:=$anchor$    join public.organizations o on o.id=e.organization_id and o.status in ('trial','active')$anchor$;
  v_marker text:=$marker$
    join private.workspace_work_admission a on a.organization_id=f.organization_id and a.allows_new_work$marker$;
  v_file_lock text:='for update of f skip locked';
begin
  if length(v_definition)-length(replace(v_definition,v_workspace,''))<>2*length(v_workspace)
    or length(v_definition)-length(replace(v_definition,v_file_lock,''))<>2*length(v_file_lock) then
    raise exception 'Restricted evidence scan fence could not match both canonical selections';
  end if;
  execute replace(replace(v_definition,v_workspace,v_workspace||v_marker),v_file_lock,
    'for share of a skip locked for update of f skip locked');
end;
$migration$;

commit;
