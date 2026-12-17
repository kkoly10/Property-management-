begin;

-- Recheck billing before the write block. Yield to a locked unit without recording
-- a failed import so that the exact validation and any assisted approval remain usable.
do $migration$
declare
  v_command constant regprocedure := 'public.commit_combined_import(uuid,text)'::regprocedure;
  v_definition text := pg_get_functiondef(v_command);
  v_approval constant text := '  perform private.require_assisted_import_precommit(v_job.organization_id,p_import_job_id);';
  v_old_plan constant text := E'    select s.plan_code into v_plan_code from public.organization_subscriptions s\n    where s.organization_id=v_job.organization_id and s.status in (''trialing'',''active'',''past_due'',''restricted'')\n    order by s.created_at desc limit 1;\n';
  v_unit_lock constant text := '      perform 1 from public.units u where u.id=v_unit_id for update;';
  v_failure_handler constant text := '  exception when others then';
  v_edit record;
begin
  for v_edit in select * from (values
    (v_approval, v_approval || $admission$

  -- Serialize commit admission with plan changes and inventory billing guards.
  -- The current-subscription index guarantees at most one candidate.
  select s.plan_code into v_plan_code
  from public.organization_subscriptions s
  where s.organization_id=v_job.organization_id
    and s.status in ('trialing','active','past_due','restricted')
    and private.billing_allows_growth(s.status,s.trial_ends_at)
    and exists (select 1 from public.plan_entitlements e
      where e.plan_code=s.plan_code and e.feature_code='imports.full' and e.enabled)
  for update of s;
  if not found then
    raise exception using errcode='23514',message='IMPORT_PLAN_UNAVAILABLE';
  end if;
$admission$),
    (v_old_plan, ''),
    (v_unit_lock, $lock$      -- A unit reactivation can already hold the unit and need the billing row.
      perform 1 from public.units u where u.id=v_unit_id for update nowait;$lock$),
    (v_failure_handler, $handler$  exception
    when lock_not_available then
      raise exception using errcode='55P03',message='IMPORT_COMMIT_BUSY';
    when others then$handler$)
  ) as edits(anchor, replacement) loop
    if length(v_definition)-length(replace(v_definition,v_edit.anchor,''))<>length(v_edit.anchor) then
      raise exception 'Combined import admission could not uniquely match %', v_edit.anchor;
    end if;
    v_definition:=replace(v_definition,v_edit.anchor,v_edit.replacement);
  end loop;
  execute v_definition;
end;
$migration$;

commit;
