begin;

-- Filter stopped workspaces before batching, then recheck under the existing
-- transactional workspace admission marker before any charge or schedule write.
create or replace function public.list_due_charge_schedule_batches(
  p_at timestamptz,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := coalesce(p_at, now());
  v_batches jsonb;
  v_invalid jsonb;
  v_blocked jsonb;
begin
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception using errcode='23514',message='INVALID_SCHEDULE_BATCH_SIZE';
  end if;

  with due as (
    -- Every active schedule on an active tenancy, carrying the reason it could NOT be charged. The
    -- reasons mirror exactly what generate_recurring_charges raises, so a schedule that reaches a
    -- batch below is one the command will accept.
    select
      s.id as schedule_id,
      p.time_zone,
      s.next_run_on,
      case
        when b.id is null or b.status <> 'open' then 'ACCOUNTING_BOOK_NOT_OPEN'
        when r.id is null or r.status <> 'active' then 'RECEIVABLE_ACCOUNT_NOT_ACTIVE'
        when p.accounting_book_id <> s.accounting_book_id
          or r.accounting_book_id <> s.accounting_book_id
          or r.currency_code <> s.currency_code
          or b.functional_currency_code <> s.currency_code then 'SCHEDULE_BOOK_CURRENCY_MISMATCH'
        else null
      end as blocked_reason
    from public.charge_schedules s
    join private.workspace_work_admission a on a.organization_id = s.organization_id and a.allows_new_work
    join public.tenancies t on t.id = s.tenancy_id and t.organization_id = s.organization_id
    join public.properties p on p.id = t.property_id and p.organization_id = s.organization_id
    left join public.accounting_books b on b.id = s.accounting_book_id and b.organization_id = s.organization_id
    left join public.receivable_accounts r on r.id = s.receivable_account_id and r.organization_id = s.organization_id
    where s.status = 'active'
      and s.next_run_on is not null
      and t.status = 'active'
  ),
  arrived as (
    -- The operational date is computed per zone, so "due" means due WHERE THE PROPERTY STANDS.
    select d.*, private.operational_date(d.time_zone, v_at) as local_date
    from due d
    where private.is_known_time_zone(d.time_zone)
      and d.next_run_on <= private.operational_date(d.time_zone, v_at)
  ),
  limited as (
    select a.*, row_number() over (partition by a.time_zone order by a.next_run_on, a.schedule_id) as rank_in_zone
    from arrived a
    where a.blocked_reason is null
  ),
  grouped as (
    select
      l.time_zone,
      l.local_date,
      count(*)::integer as schedule_count,
      array_agg(l.schedule_id order by l.schedule_id) as schedule_ids,
      string_agg(l.schedule_id::text || '@' || l.next_run_on::text, ',' order by l.schedule_id) as pairs
    from limited l
    where l.rank_in_zone <= p_limit
    group by l.time_zone, l.local_date
  )
  select
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'timeZone', g.time_zone,
        'localDate', g.local_date,
        'scheduleCount', g.schedule_count,
        'scheduleIds', to_jsonb(g.schedule_ids),
        -- Over (schedule, next_run_on) PAIRS, not ids alone: an unchanged due set still replays, but a
        -- charged period changes the pair, so arrears clear one run at a time instead of one per day.
        'workerRunId', 'rent-' || g.local_date::text || '-'
          || left(encode(sha256(convert_to(g.time_zone || '|' || g.pairs, 'UTF8')), 'hex'), 32)
      ) order by g.time_zone)
      from grouped g
    ), '[]'::jsonb),
    coalesce((
      -- Reported, never carried into a batch where they would roll back every healthy schedule beside
      -- them. Visible instead of silently poisoning their neighbours.
      select jsonb_agg(jsonb_build_object(
        'scheduleId', a.schedule_id,
        'timeZone', a.time_zone,
        'localDate', a.local_date,
        'reason', a.blocked_reason
      ) order by a.schedule_id)
      from arrived a
      where a.blocked_reason is not null
    ), '[]'::jsonb)
  into v_batches, v_blocked;

  select coalesce(jsonb_agg(distinct to_jsonb(z.time_zone)), '[]'::jsonb)
  into v_invalid
  from (
    select distinct p.time_zone
    from public.charge_schedules s
    join private.workspace_work_admission a on a.organization_id = s.organization_id and a.allows_new_work
    join public.tenancies t on t.id = s.tenancy_id and t.organization_id = s.organization_id
    join public.properties p on p.id = t.property_id and p.organization_id = s.organization_id
    where s.status = 'active' and s.next_run_on is not null and t.status = 'active'
  ) z
  where not private.is_known_time_zone(z.time_zone);

  return jsonb_build_object(
    'evaluatedAt', v_at,
    'batchCount', jsonb_array_length(v_batches),
    'batches', v_batches,
    'invalidTimeZones', v_invalid,
    'blockedSchedules', v_blocked
  );
end;
$$;

create or replace function public.generate_recurring_charges(
  p_run_date date,
  p_schedule_ids uuid[],
  p_worker_run_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request_hash text;
  v_previous private.charge_generation_runs%rowtype;
  v_schedule public.charge_schedules%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_book public.accounting_books%rowtype;
  v_receivable public.receivable_accounts%rowtype;
  v_ar_account_id uuid;
  v_income_account_id uuid;
  v_charge_id uuid;
  v_journal_transaction_id uuid;
  v_correlation_id uuid;
  v_next_run_on date;
  v_charge_ids uuid[] := '{}'::uuid[];
  v_response jsonb;
  v_deferred_count integer := 0;
  v_processed_count integer := 0;
begin
  if p_run_date is null then raise exception using errcode='23514',message='RUN_DATE_REQUIRED'; end if;
  if p_worker_run_id is null or length(trim(p_worker_run_id)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_WORKER_RUN_ID';
  end if;
  if p_schedule_ids is not null and cardinality(p_schedule_ids)>500 then
    raise exception using errcode='54000',message='TOO_MANY_SCHEDULE_IDS';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_worker_run_id,0));
  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'runDate',p_run_date,
    'scheduleIds',case when p_schedule_ids is null then null else (select jsonb_agg(s.id order by s.id) from unnest(p_schedule_ids) s(id)) end
  )::text,'UTF8')),'hex');
  select * into v_previous from private.charge_generation_runs r where r.worker_run_id=p_worker_run_id;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='WORKER_RUN_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body||jsonb_build_object('replayed',true); end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;
  insert into private.charge_generation_runs(worker_run_id,request_hash,run_date,schedule_ids)
  values (trim(p_worker_run_id),v_request_hash,p_run_date,p_schedule_ids);

  for v_schedule in
    select s.* from public.charge_schedules s
    where s.status='active' and s.next_run_on is not null and s.next_run_on<=p_run_date
      and (p_schedule_ids is null or s.id=any(p_schedule_ids))
    order by s.id
    for update
  loop
    -- Keep this shared marker through posting and schedule advancement. A closure
    -- transaction can take the marker without locking any of these domain rows.
    if not private.lock_workspace_open_for_new_work(v_schedule.organization_id) then
      v_deferred_count := v_deferred_count + 1;
      continue;
    end if;
    v_processed_count := v_processed_count + 1;
    if v_schedule.ends_on is not null and v_schedule.next_run_on>v_schedule.ends_on then
      update public.charge_schedules set status='ended',next_run_on=null where id=v_schedule.id;
      continue;
    end if;
    if v_schedule.amount_minor=0 then
      update public.charge_schedules set status='ended',next_run_on=null where id=v_schedule.id;
      continue;
    end if;

    select t.* into v_tenancy from public.tenancies t
    where t.id=v_schedule.tenancy_id and t.organization_id=v_schedule.organization_id and t.status='active';
    if not found then raise exception using errcode='23514',message='TENANCY_NOT_ACTIVE',detail=v_schedule.tenancy_id::text; end if;
    select p.* into v_property from public.properties p
    where p.id=v_tenancy.property_id and p.organization_id=v_schedule.organization_id;
    select b.* into v_book from public.accounting_books b
    where b.id=v_schedule.accounting_book_id and b.organization_id=v_schedule.organization_id and b.status='open';
    if not found then raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN'; end if;
    select r.* into v_receivable from public.receivable_accounts r
    where r.id=v_schedule.receivable_account_id and r.organization_id=v_schedule.organization_id and r.status='active';
    if not found then raise exception using errcode='23514',message='RECEIVABLE_ACCOUNT_NOT_ACTIVE'; end if;
    if v_property.accounting_book_id<>v_schedule.accounting_book_id
      or v_receivable.accounting_book_id<>v_schedule.accounting_book_id
      or v_receivable.currency_code<>v_schedule.currency_code
      or v_book.functional_currency_code<>v_schedule.currency_code then
      raise exception using errcode='23514',message='SCHEDULE_BOOK_CURRENCY_MISMATCH';
    end if;

    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
    values (v_schedule.organization_id,v_schedule.accounting_book_id,'1100','Accounts receivable','asset','debit')
    on conflict (accounting_book_id,account_code) do nothing;
    select a.id into v_ar_account_id from public.ledger_accounts a
    where a.accounting_book_id=v_schedule.accounting_book_id and a.account_code='1100'
      and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
    if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;
    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
    values (v_schedule.organization_id,v_schedule.accounting_book_id,'4000','Rental income','revenue','credit')
    on conflict (accounting_book_id,account_code) do nothing;
    select a.id into v_income_account_id from public.ledger_accounts a
    where a.accounting_book_id=v_schedule.accounting_book_id and a.account_code='4000'
      and a.account_class='revenue' and a.normal_balance='credit' and a.status='active';
    if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='4000'; end if;

    v_charge_id := gen_random_uuid();
    v_journal_transaction_id := gen_random_uuid();
    v_correlation_id := gen_random_uuid();
    insert into public.journal_transactions(
      id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,
      idempotency_key,currency_code,correlation_id,metadata
    ) values (
      v_journal_transaction_id,v_schedule.organization_id,v_property.operating_entity_id,v_schedule.accounting_book_id,'rent_charge',v_schedule.next_run_on,'charge',v_charge_id,
      'charge:'||v_schedule.id||':'||v_schedule.next_run_on||':'||v_schedule.charge_type,v_schedule.currency_code,v_correlation_id,
      jsonb_build_object('scheduleId',v_schedule.id,'workerRunId',p_worker_run_id)
    );
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_journal_transaction_id,v_schedule.organization_id,v_schedule.accounting_book_id,v_ar_account_id,v_schedule.amount_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,'Rent receivable'
    );
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_journal_transaction_id,v_schedule.organization_id,v_schedule.accounting_book_id,v_income_account_id,v_schedule.amount_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,'Rental income'
    );
    insert into public.charges(
      id,organization_id,accounting_book_id,receivable_account_id,tenancy_id,charge_schedule_id,charge_type,description,due_date,
      amount_minor,currency_code,status,journal_transaction_id
    ) values (
      v_charge_id,v_schedule.organization_id,v_schedule.accounting_book_id,v_receivable.id,v_tenancy.id,v_schedule.id,v_schedule.charge_type,
      'Rent due '||v_schedule.next_run_on,v_schedule.next_run_on,v_schedule.amount_minor,v_schedule.currency_code,'open',v_journal_transaction_id
    );

    v_next_run_on := private.next_charge_run_on(v_schedule.cadence,v_schedule.next_run_on,v_schedule.due_day);
    update public.charge_schedules
    set next_run_on=case when v_schedule.ends_on is not null and v_next_run_on>v_schedule.ends_on then null else v_next_run_on end,
        status=case when v_next_run_on is null or (v_schedule.ends_on is not null and v_next_run_on>v_schedule.ends_on) then 'ended' else 'active' end
    where id=v_schedule.id;
    insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (v_schedule.organization_id,'system','charge.posted','charge',v_charge_id,v_correlation_id,jsonb_build_object(
      'scheduleId',v_schedule.id,'tenancyId',v_tenancy.id,'amountMinor',v_schedule.amount_minor,'currencyCode',v_schedule.currency_code,'dueDate',v_schedule.next_run_on,'journalTransactionId',v_journal_transaction_id
    ));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (v_schedule.organization_id,'charge.posted','charge',v_charge_id,v_correlation_id,jsonb_build_object(
      'chargeId',v_charge_id,'amountMinor',v_schedule.amount_minor,'currency',v_schedule.currency_code,'dueDate',v_schedule.next_run_on,'journalTransactionId',v_journal_transaction_id
    ));
    v_charge_ids := array_append(v_charge_ids,v_charge_id);
  end loop;

  v_response := jsonb_build_object('workerRunId',p_worker_run_id,'runDate',p_run_date,'chargeIds',to_jsonb(v_charge_ids),'generatedCount',cardinality(v_charge_ids),'replayed',false);
  if v_deferred_count > 0 then
    v_response := v_response || jsonb_build_object('deferredClosureSchedules',v_deferred_count);
    if v_processed_count = 0 then
      -- No schedule was changed. The same local-day batch must remain usable
      -- if the workspace reopens with the same set of due schedule periods.
      delete from private.charge_generation_runs where worker_run_id=trim(p_worker_run_id);
      return v_response;
    end if;
  end if;
  update private.charge_generation_runs
  set state='completed',response_body=v_response,completed_at=now()
  where worker_run_id=p_worker_run_id;
  return v_response;
end;
$$;

commit;
