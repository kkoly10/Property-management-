begin;

create function private.workspace_rent_batch_id(
  p_organization_id uuid, p_time_zone text, p_local_date date, p_schedules jsonb
)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select 'rent-workspace-' || encode(sha256(convert_to(
    jsonb_build_array(p_organization_id, p_time_zone, p_local_date, p_schedules)::text, 'UTF8'
  )), 'hex');
$$;

revoke all on function private.workspace_rent_batch_id(uuid,text,date,jsonb) from public, anon, authenticated;

create function public.list_due_workspace_charge_batches(p_at timestamptz, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := coalesce(p_at, now());
  v_result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception using errcode = '23514', message = 'INVALID_SCHEDULE_BATCH_SIZE';
  end if;

  with candidates as (
    select s.id as schedule_id, s.organization_id, p.time_zone, s.next_run_on,
      case
        when b.id is null or b.status <> 'open' then 'ACCOUNTING_BOOK_NOT_OPEN'
        when r.id is null or r.status <> 'active' then 'RECEIVABLE_ACCOUNT_NOT_ACTIVE'
        when p.accounting_book_id <> s.accounting_book_id
          or r.accounting_book_id <> s.accounting_book_id
          or r.currency_code <> s.currency_code
          or b.functional_currency_code <> s.currency_code then 'SCHEDULE_BOOK_CURRENCY_MISMATCH'
      end as blocked_reason
    from public.charge_schedules s
    join private.workspace_work_admission a on a.organization_id = s.organization_id and a.allows_new_work
    join public.tenancies t on t.id = s.tenancy_id and t.organization_id = s.organization_id
    join public.properties p on p.id = t.property_id and p.organization_id = s.organization_id
    left join public.accounting_books b on b.id = s.accounting_book_id and b.organization_id = s.organization_id
    left join public.receivable_accounts r on r.id = s.receivable_account_id and r.organization_id = s.organization_id
    where s.status = 'active' and s.next_run_on is not null and t.status = 'active'
  ),
  zone_dates as (
    select z.time_zone, case when private.is_known_time_zone(z.time_zone)
      then private.operational_date(z.time_zone, v_at)
    end as local_date
    from (select distinct time_zone from candidates) z
  ),
  arrived as (
    select c.*, z.local_date
    from candidates c join zone_dates z using (time_zone)
    where c.next_run_on <= z.local_date
  ),
  by_workspace as (
    select a.*, row_number() over (
      partition by a.time_zone, a.organization_id order by a.next_run_on, a.schedule_id
    ) as workspace_rank
    from arrived a where a.blocked_reason is null
  ),
  by_zone as (
    -- Interleave workspaces before applying the existing cap for each time zone.
    select w.*, row_number() over (
      partition by w.time_zone order by w.workspace_rank, w.next_run_on, w.schedule_id
    ) as zone_rank
    from by_workspace w
  ),
  batches as (
    select organization_id, time_zone, local_date, min(zone_rank) as first_rank,
      count(*)::integer as schedule_count, jsonb_agg(jsonb_build_object(
        'scheduleId', schedule_id, 'nextRunOn', next_run_on
      ) order by schedule_id) as schedules
    from by_zone where zone_rank <= p_limit
    group by organization_id, time_zone, local_date
  )
  select jsonb_build_object(
    'evaluatedAt', v_at,
    'batchCount', (select count(*) from batches),
    'batches', coalesce((select jsonb_agg(jsonb_build_object(
      'organizationId', b.organization_id, 'timeZone', b.time_zone, 'localDate', b.local_date,
      'scheduleCount', b.schedule_count, 'schedules', b.schedules,
      'workerRunId', private.workspace_rent_batch_id(b.organization_id, b.time_zone, b.local_date, b.schedules)
    ) order by b.first_rank, b.time_zone, b.organization_id) from batches b), '[]'::jsonb),
    'scheduleLimitReached', exists (select from by_zone where zone_rank > p_limit),
    'invalidTimeZones', coalesce((select jsonb_agg(z.time_zone order by z.time_zone)
      from zone_dates z where z.local_date is null), '[]'::jsonb),
    'blockedSchedules', coalesce((select jsonb_agg(jsonb_build_object(
      'scheduleId', a.schedule_id, 'timeZone', a.time_zone, 'localDate', a.local_date, 'reason', a.blocked_reason
    ) order by a.schedule_id) from arrived a where a.blocked_reason is not null), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

create function public.generate_workspace_recurring_charges(
  p_at timestamptz, p_organization_id uuid, p_time_zone text, p_local_date date,
  p_schedules jsonb, p_worker_run_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '750ms'
as $$
declare
  v_schedule_ids uuid[];
  v_schedules jsonb;
  v_count integer;
  v_matched integer;
begin
  if p_at is null or p_organization_id is null or p_local_date is null
    or not coalesce(private.is_known_time_zone(p_time_zone), false)
    or jsonb_typeof(p_schedules) is distinct from 'array' then
    raise exception using errcode = '23514', message = 'INVALID_WORKSPACE_RENT_BATCH';
  end if;
  v_count := jsonb_array_length(p_schedules);
  if v_count not between 1 and 500 or p_local_date <> private.operational_date(p_time_zone, p_at) then
    raise exception using errcode = '23514', message = 'INVALID_WORKSPACE_RENT_BATCH';
  end if;

  select array_agg(e."scheduleId" order by e."scheduleId"), jsonb_agg(jsonb_build_object(
    'scheduleId', e."scheduleId", 'nextRunOn', e."nextRunOn"
  ) order by e."scheduleId")
  into v_schedule_ids, v_schedules
  from jsonb_to_recordset(p_schedules) as e("scheduleId" uuid, "nextRunOn" date)
  where e."scheduleId" is not null and e."nextRunOn" <= p_local_date;

  if v_schedule_ids is null or cardinality(v_schedule_ids) <> v_count
    or (select count(distinct id) from unnest(v_schedule_ids) s(id)) <> v_count
    or p_schedules <> v_schedules
    or p_worker_run_id is distinct from private.workspace_rent_batch_id(p_organization_id, p_time_zone, p_local_date, v_schedules) then
    raise exception using errcode = '23514', message = 'INVALID_WORKSPACE_RENT_BATCH';
  end if;

  begin
    -- Match the posting command's advisory key and schedule lock order. A completed
    -- batch can replay after the schedules have moved on to their next periods.
    perform pg_advisory_xact_lock(hashtextextended(p_worker_run_id, 0));
    if not exists (select from private.charge_generation_runs r where r.worker_run_id = p_worker_run_id) then
      perform s.id
      from jsonb_to_recordset(v_schedules) as e("scheduleId" uuid, "nextRunOn" date)
      join public.charge_schedules s on s.id = e."scheduleId" and s.organization_id = p_organization_id
      join public.tenancies t on t.id = s.tenancy_id and t.organization_id = s.organization_id
      join public.properties p on p.id = t.property_id and p.organization_id = s.organization_id
      where s.status = 'active' and s.next_run_on = e."nextRunOn"
        and t.status = 'active' and p.time_zone = p_time_zone
      order by s.id
      for update of s for share of t, p;
      get diagnostics v_matched = row_count;
      if v_matched <> v_count then
        return jsonb_build_object('deferredReason', 'stale', 'deferredSchedules', v_count);
      end if;
    end if;

    -- The existing command owns workspace admission, posting, period advancement and its receipt.
    return public.generate_recurring_charges(p_local_date, v_schedule_ids, p_worker_run_id);
  exception when lock_not_available then
    -- This subtransaction rolls back any effects if a downstream lock is unavailable.
    return jsonb_build_object('deferredReason', 'locked', 'deferredSchedules', v_count);
  end;
end;
$$;

revoke all on function public.list_due_workspace_charge_batches(timestamptz,integer) from public, anon, authenticated;
grant execute on function public.list_due_workspace_charge_batches(timestamptz,integer) to service_role;
revoke all on function public.generate_workspace_recurring_charges(timestamptz,uuid,text,date,jsonb,text) from public, anon, authenticated;
grant execute on function public.generate_workspace_recurring_charges(timestamptz,uuid,text,date,jsonb,text) to service_role;

commit;
