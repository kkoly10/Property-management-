begin;

-- Recurring charges other than rent, automatic late fees, and the move-in gap the tenancy page offers to prorate.
--
-- Recurring charges. public.charge_schedules always allowed any charge type, but only rent schedules were ever
-- created, and the generator booked every schedule as rent (4000, "Rent due …"). A parking space, a pet fee or a
-- flat utility share is now its own schedule (add_recurring_tenancy_charge / end_recurring_tenancy_charge). The
-- generator books it to 4200 other tenant income, the same account post_tenancy_charge uses for one-off charges,
-- so owner statements already show it. Every reader that means "the rent" already filters charge_type='rent';
-- the three that show "next due" summed nothing and picked one schedule, so they now add up every schedule due
-- on the earliest date (and skip a schedule already past its own end, which a planned rent change leaves behind
-- until the generator retires it).
--
-- Late fees. A per-tenancy rule (flat amount or a percentage of the late rent charge, after a grace period).
-- assess_due_late_fees, run hourly by the recurring-charges cron, posts one fee per late rent charge, the day
-- after due date + grace days in the property's time zone, never for rent due before the rule took effect,
-- never while an online payment for that charge is in flight. One fee per charge is enforced by a unique index.
-- Crecy does not yet know each state's cap; staff confirm the rule follows their lease and local law.

alter table public.charge_schedules
  add column if not exists description text check (description is null or length(description) between 3 and 120);

alter table public.charges add column if not exists late_fee_for_charge_id uuid;
alter table public.charges add constraint charges_late_fee_for_charge_fk foreign key (organization_id,late_fee_for_charge_id)
  references public.charges(organization_id,id) on delete restrict;
create unique index if not exists charges_one_late_fee_per_charge on public.charges(late_fee_for_charge_id)
  where late_fee_for_charge_id is not null;

alter table public.tenancies
  add column if not exists late_fee_kind text check (late_fee_kind in ('flat','percent')),
  add column if not exists late_fee_amount_minor bigint,
  add column if not exists late_fee_percent_bps integer,
  add column if not exists late_fee_grace_days smallint,
  add column if not exists late_fee_effective_on date,
  add column if not exists late_fee_updated_at timestamptz,
  add column if not exists late_fee_updated_by uuid references auth.users(id) on delete restrict;
alter table public.tenancies add constraint tenancies_late_fee_rule_shape check (
  (late_fee_kind is null and late_fee_amount_minor is null and late_fee_percent_bps is null
    and late_fee_grace_days is null and late_fee_effective_on is null)
  or (late_fee_kind='flat' and late_fee_amount_minor between 100 and 100000 and late_fee_percent_bps is null
    and late_fee_grace_days between 0 and 30 and late_fee_effective_on is not null)
  or (late_fee_kind='percent' and late_fee_percent_bps between 1 and 2000 and late_fee_amount_minor is null
    and late_fee_grace_days between 0 and 30 and late_fee_effective_on is not null)
);

create function private.tenant_charge_label(p_charge_type text)
returns text language sql immutable set search_path = '' as $$
  select case p_charge_type when 'rent' then 'Rent' when 'late_fee' then 'Late fee' when 'utility' then 'Utilities'
    when 'parking' then 'Parking' when 'pet_fee' then 'Pet fee' when 'damage' then 'Damages' when 'cleaning' then 'Cleaning'
    else 'Charge' end
$$;
revoke all on function private.tenant_charge_label(text) from public,anon,authenticated,service_role;

create function private.is_recurring_tenant_charge_type(p_charge_type text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_charge_type in ('utility','parking','pet_fee','cleaning','other'),false)
$$;
revoke all on function private.is_recurring_tenant_charge_type(text) from public,anon,authenticated,service_role;


create or replace function private.post_tenant_charge(
  p_tenancy public.tenancies,
  p_property public.properties,
  p_book public.accounting_books,
  p_receivable public.receivable_accounts,
  p_charge_type text,
  p_description text,
  p_amount_minor bigint,
  p_due_date date,
  p_actor_id uuid,
  p_correlation_id uuid,
  p_metadata jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_charge_id uuid := gen_random_uuid();
  v_journal_transaction_id uuid := gen_random_uuid();
  v_income_code text := private.tenant_charge_income_account(p_charge_type);
  v_ar_account_id uuid;
  v_income_account_id uuid;
begin
  insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
  values (p_book.organization_id,p_book.id,'1100','Accounts receivable','asset','debit')
  on conflict (accounting_book_id,account_code) do nothing;
  select a.id into v_ar_account_id from public.ledger_accounts a
  where a.accounting_book_id=p_book.id and a.account_code='1100' and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;

  insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
  values (p_book.organization_id,p_book.id,v_income_code,
    case v_income_code when '4000' then 'Rental income' else 'Other tenant income' end,'revenue','credit')
  on conflict (accounting_book_id,account_code) do nothing;
  select a.id into v_income_account_id from public.ledger_accounts a
  where a.accounting_book_id=p_book.id and a.account_code=v_income_code and a.account_class='revenue' and a.normal_balance='credit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail=v_income_code; end if;

  insert into public.journal_transactions(
    id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,
    idempotency_key,currency_code,correlation_id,created_by,metadata
  ) values (
    v_journal_transaction_id,p_book.organization_id,p_book.operating_entity_id,p_book.id,'tenant_charge',
    (now() at time zone p_property.time_zone)::date,'charge',v_charge_id,'tenant-charge:'||v_charge_id,
    p_receivable.currency_code,p_correlation_id,p_actor_id,
    coalesce(p_metadata,'{}'::jsonb)||jsonb_build_object('tenancyId',p_tenancy.id,'chargeType',p_charge_type)
  );
  insert into public.journal_entries(
    journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
  ) values (
    v_journal_transaction_id,p_book.organization_id,p_book.id,v_ar_account_id,p_amount_minor,p_property.id,p_tenancy.unit_id,p_tenancy.id,p_receivable.id,
    left('Receivable: '||p_description,240)
  );
  insert into public.journal_entries(
    journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
  ) values (
    v_journal_transaction_id,p_book.organization_id,p_book.id,v_income_account_id,p_amount_minor,p_property.id,p_tenancy.unit_id,p_tenancy.id,p_receivable.id,
    left(p_description,240)
  );
  insert into public.charges(
    id,organization_id,accounting_book_id,receivable_account_id,tenancy_id,charge_schedule_id,charge_type,description,due_date,
    amount_minor,currency_code,status,journal_transaction_id
  ) values (
    v_charge_id,p_book.organization_id,p_book.id,p_receivable.id,p_tenancy.id,null,p_charge_type,p_description,p_due_date,
    p_amount_minor,p_receivable.currency_code,'open',v_journal_transaction_id
  );

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_book.organization_id,p_actor_id,case when p_actor_id is null then 'system' else 'user' end,'charge.posted','charge',v_charge_id,p_correlation_id,jsonb_build_object(
    'tenancyId',p_tenancy.id,'chargeType',p_charge_type,'description',p_description,'amountMinor',p_amount_minor,
    'currencyCode',p_receivable.currency_code,'dueDate',p_due_date,'journalTransactionId',v_journal_transaction_id));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_book.organization_id,'charge.posted','charge',v_charge_id,p_correlation_id,jsonb_build_object(
    'chargeId',v_charge_id,'chargeType',p_charge_type,'amountMinor',p_amount_minor,'currency',p_receivable.currency_code,
    'dueDate',p_due_date,'journalTransactionId',v_journal_transaction_id));

  return jsonb_build_object('chargeId',v_charge_id,'journalTransactionId',v_journal_transaction_id);
end;
$$;

revoke all on function private.post_tenant_charge(public.tenancies,public.properties,public.accounting_books,public.receivable_accounts,text,text,bigint,date,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;

-- Unchanged for rent. Other schedules book to 4200 with their own description.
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
    values (v_schedule.organization_id,v_schedule.accounting_book_id,private.tenant_charge_income_account(v_schedule.charge_type),
      case when v_schedule.charge_type='rent' then 'Rental income' else 'Other tenant income' end,'revenue','credit')
    on conflict (accounting_book_id,account_code) do nothing;
    select a.id into v_income_account_id from public.ledger_accounts a
    where a.accounting_book_id=v_schedule.accounting_book_id and a.account_code=private.tenant_charge_income_account(v_schedule.charge_type)
      and a.account_class='revenue' and a.normal_balance='credit' and a.status='active';
    if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail=private.tenant_charge_income_account(v_schedule.charge_type); end if;

    v_charge_id := gen_random_uuid();
    v_journal_transaction_id := gen_random_uuid();
    v_correlation_id := gen_random_uuid();
    insert into public.journal_transactions(
      id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,
      idempotency_key,currency_code,correlation_id,metadata
    ) values (
      v_journal_transaction_id,v_schedule.organization_id,v_property.operating_entity_id,v_schedule.accounting_book_id,
      case when v_schedule.charge_type='rent' then 'rent_charge' else 'tenant_charge' end,v_schedule.next_run_on,'charge',v_charge_id,
      'charge:'||v_schedule.id||':'||v_schedule.next_run_on||':'||v_schedule.charge_type,v_schedule.currency_code,v_correlation_id,
      jsonb_build_object('scheduleId',v_schedule.id,'workerRunId',p_worker_run_id,'chargeType',v_schedule.charge_type)
    );
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_journal_transaction_id,v_schedule.organization_id,v_schedule.accounting_book_id,v_ar_account_id,v_schedule.amount_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,
      case when v_schedule.charge_type='rent' then 'Rent receivable' else left('Receivable: '||coalesce(v_schedule.description,private.tenant_charge_label(v_schedule.charge_type)),240) end
    );
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_journal_transaction_id,v_schedule.organization_id,v_schedule.accounting_book_id,v_income_account_id,v_schedule.amount_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,
      case when v_schedule.charge_type='rent' then 'Rental income' else left(coalesce(v_schedule.description,private.tenant_charge_label(v_schedule.charge_type)),240) end
    );
    insert into public.charges(
      id,organization_id,accounting_book_id,receivable_account_id,tenancy_id,charge_schedule_id,charge_type,description,due_date,
      amount_minor,currency_code,status,journal_transaction_id
    ) values (
      v_charge_id,v_schedule.organization_id,v_schedule.accounting_book_id,v_receivable.id,v_tenancy.id,v_schedule.id,v_schedule.charge_type,
      case when v_schedule.charge_type='rent' then 'Rent due '||v_schedule.next_run_on
        else coalesce(v_schedule.description,private.tenant_charge_label(v_schedule.charge_type))||' due '||v_schedule.next_run_on end,v_schedule.next_run_on,v_schedule.amount_minor,v_schedule.currency_code,'open',v_journal_transaction_id
    );

    v_next_run_on := private.next_charge_run_on(v_schedule.cadence,v_schedule.next_run_on,v_schedule.due_day);
    update public.charge_schedules
    set next_run_on=case when v_schedule.ends_on is not null and v_next_run_on>v_schedule.ends_on then null else v_next_run_on end,
        status=case when v_next_run_on is null or (v_schedule.ends_on is not null and v_next_run_on>v_schedule.ends_on) then 'ended' else 'active' end
    where id=v_schedule.id;
    insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (v_schedule.organization_id,'system','charge.posted','charge',v_charge_id,v_correlation_id,jsonb_build_object(
      'scheduleId',v_schedule.id,'tenancyId',v_tenancy.id,'chargeType',v_schedule.charge_type,'amountMinor',v_schedule.amount_minor,'currencyCode',v_schedule.currency_code,'dueDate',v_schedule.next_run_on,'journalTransactionId',v_journal_transaction_id
    ));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (v_schedule.organization_id,'charge.posted','charge',v_charge_id,v_correlation_id,jsonb_build_object(
      'chargeId',v_charge_id,'chargeType',v_schedule.charge_type,'amountMinor',v_schedule.amount_minor,'currency',v_schedule.currency_code,'dueDate',v_schedule.next_run_on,'journalTransactionId',v_journal_transaction_id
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

create or replace function public.get_operator_receivables_summary()
returns jsonb language sql stable security definer set search_path = '' as $$
  with scoped as (
    select t.id as tenancy_id,t.status as tenancy_status,p.name as property_name,u.unit_code,l.currency_code,
      coalesce((select sum(e.debit_minor-e.credit_minor) from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id where e.organization_id=t.organization_id and e.receivable_account_id=t.receivable_account_id and e.tenancy_id=t.id and a.account_code='1100'),0) as balance_minor,
      coalesce(open_charge.due_date,schedule.next_run_on) as next_due_date,
      coalesce(open_charge.remaining_minor,schedule.amount_minor) as next_due_amount_minor,
      coalesce(open_charge.status::text,case when schedule.next_run_on is null then null else 'scheduled' end) as next_due_status
    from public.tenancies t join public.properties p on p.id=t.property_id join public.units u on u.id=t.unit_id join public.leases l on l.id=t.lease_id
    left join lateral (select c.due_date,c.amount_minor-coalesce(a.allocated_minor,0) as remaining_minor,c.status,c.created_at from public.charges c
      left join lateral (select sum(pa.amount_minor) as allocated_minor from public.payment_allocations pa where pa.charge_id=c.id and pa.reversed_at is null) a on true
      where c.tenancy_id=t.id and c.status in ('open','partially_paid') order by c.due_date,c.created_at limit 1) open_charge on true
    left join lateral (select s.next_run_on,sum(s.amount_minor)::bigint as amount_minor from public.charge_schedules s where s.tenancy_id=t.id and s.status='active' and s.next_run_on is not null and (s.ends_on is null or s.next_run_on<=s.ends_on) group by s.next_run_on order by s.next_run_on limit 1) schedule on true
    where t.status in ('scheduled','active','notice_given','move_out_in_progress','closed') and (private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage'))
  ) select jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('tenancyId',tenancy_id,'tenancyStatus',tenancy_status,'propertyName',property_name,'unitCode',unit_code,'currencyCode',currency_code,'balanceMinor',balance_minor,'nextDueDate',next_due_date,'nextDueAmountMinor',next_due_amount_minor,'nextDueStatus',next_due_status) order by property_name,unit_code),'[]'::jsonb)) from scoped where tenancy_status<>'closed' or balance_minor<>0 or next_due_status in ('open','partially_paid')
$$;

create or replace function public.get_resident_balance_summary()
returns jsonb language sql stable security definer set search_path = '' as $$
  with scoped as (
    select t.id as tenancy_id,t.status as tenancy_status,p.name as property_name,u.unit_code,l.currency_code,
      coalesce((select sum(e.debit_minor-e.credit_minor) from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id where e.organization_id=t.organization_id and e.receivable_account_id=t.receivable_account_id and e.tenancy_id=t.id and a.account_code='1100'),0) as balance_minor,
      coalesce(open_charge.due_date,schedule.next_run_on) as next_due_date,
      coalesce(open_charge.remaining_minor,schedule.amount_minor) as next_due_amount_minor,
      coalesce(open_charge.status::text,case when schedule.next_run_on is null then null else 'scheduled' end) as next_due_status
    from public.tenancies t join public.properties p on p.id=t.property_id join public.units u on u.id=t.unit_id join public.leases l on l.id=t.lease_id
    left join lateral (select c.due_date,c.amount_minor-coalesce(a.allocated_minor,0) as remaining_minor,c.status,c.created_at from public.charges c
      left join lateral (select sum(pa.amount_minor) as allocated_minor from public.payment_allocations pa where pa.charge_id=c.id and pa.reversed_at is null) a on true
      where c.tenancy_id=t.id and c.status in ('open','partially_paid') order by c.due_date,c.created_at limit 1) open_charge on true
    left join lateral (select s.next_run_on,sum(s.amount_minor)::bigint as amount_minor from public.charge_schedules s where s.tenancy_id=t.id and s.status='active' and s.next_run_on is not null and (s.ends_on is null or s.next_run_on<=s.ends_on) group by s.next_run_on order by s.next_run_on limit 1) schedule on true
    where t.status in ('scheduled','active','notice_given','move_out_in_progress','closed') and private.can_access_tenancy_finances(t.id,auth.uid())
  ) select jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('tenancyId',tenancy_id,'tenancyStatus',tenancy_status,'propertyName',property_name,'unitCode',unit_code,'currencyCode',currency_code,'balanceMinor',balance_minor,'nextDueDate',next_due_date,'nextDueAmountMinor',next_due_amount_minor,'nextDueStatus',next_due_status) order by property_name,unit_code),'[]'::jsonb)) from scoped
$$;

create or replace function public.get_operator_receivable_page(
  p_organization_id uuid,p_property_id uuid,p_after_id uuid,p_tenancy_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 or (p_after_id is not null and p_tenancy_id is not null) then
    raise exception using errcode='22023',message='INVALID_RECEIVABLE_PAGE_REQUEST';
  end if;

  return (
    with allowed_properties as materialized (
      select p.id,p.name from public.properties p where p.organization_id=p_organization_id
        and (private.has_property_access(p.id,'finance.read') or private.has_property_access(p.id,'finance.manage'))
    ), signed as materialized (
      select t.id,t.property_id,t.status,p.name as property_name,u.unit_code,l.currency_code,
        coalesce((select sum(e.debit_minor-e.credit_minor)
          from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
          where e.organization_id=t.organization_id and e.receivable_account_id=t.receivable_account_id
            and e.tenancy_id=t.id and a.account_code='1100'),0) as balance_minor
      from public.tenancies t join allowed_properties p on p.id=t.property_id
      join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id
      join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      where t.organization_id=p_organization_id and t.status in ('scheduled','active','notice_given','move_out_in_progress','closed')
    ), eligible as materialized (
      select s.* from signed s where s.status<>'closed' or s.balance_minor<>0 or exists(
        select 1 from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=s.id
          and c.status in ('open','partially_paid')
      )
    ), totals as (
      select currency_code,coalesce(sum(balance_minor) filter(where balance_minor>0),0) as outstanding,
        coalesce(sum(-balance_minor) filter(where balance_minor<0),0) as credit
      from eligible group by currency_code
    ), matching as materialized (
      select e.* from eligible e where (p_property_id is null or e.property_id=p_property_id)
        and (p_tenancy_id is null or e.id=p_tenancy_id)
    ), cursor_row as (
      select m.id,m.property_name,m.unit_code from matching m where m.id=p_after_id
    ), candidates as materialized (
      select m.* from matching m where p_after_id is null or exists (
        select 1 from cursor_row c where (m.property_name,m.unit_code,m.id)>(c.property_name,c.unit_code,c.id)
      )
      order by m.property_name,m.unit_code,m.id limit p_limit+1
    ), page as materialized (
      select * from candidates order by property_name,unit_code,id limit p_limit
    ), lines as (
      select coalesce(jsonb_agg(jsonb_build_object(
        'tenancyId',p.id,'tenancyStatus',p.status,'propertyName',p.property_name,'unitCode',p.unit_code,
        'currencyCode',p.currency_code,'balanceMinor',p.balance_minor,
        'nextDueDate',coalesce(open_charge.due_date,schedule.next_run_on),
        'nextDueAmountMinor',coalesce(open_charge.remaining_minor,schedule.amount_minor),
        'nextDueStatus',coalesce(open_charge.status::text,case when schedule.next_run_on is not null then 'scheduled' end)
      ) order by p.property_name,p.unit_code,p.id),'[]'::jsonb) as items
      from page p
      left join lateral (
        select c.due_date,c.status,c.amount_minor-coalesce((select sum(a.amount_minor) from public.payment_allocations a
          where a.organization_id=c.organization_id and a.charge_id=c.id and a.reversed_at is null),0) as remaining_minor
        from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=p.id
          and c.status in ('open','partially_paid') order by c.due_date,c.created_at,c.id limit 1
      ) open_charge on true
      left join lateral (
        select s.next_run_on,sum(s.amount_minor)::bigint as amount_minor from public.charge_schedules s
        where s.organization_id=p_organization_id and s.tenancy_id=p.id and s.status='active' and s.next_run_on is not null
          and (s.ends_on is null or s.next_run_on<=s.ends_on)
        group by s.next_run_on order by s.next_run_on limit 1
      ) schedule on true
    )
    select jsonb_build_object(
      'items',items,'total',(select count(*) from matching),
      'unavailable',(p_property_id is not null and not exists(select 1 from allowed_properties where id=p_property_id))
        or (p_after_id is not null and not exists(select 1 from cursor_row))
        or (p_tenancy_id is not null and not exists(select 1 from matching)),
      'nextId',case when (select count(*) from candidates)>p_limit then
        (select id from page order by property_name desc,unit_code desc,id desc limit 1) end,
      'totals',coalesce((select jsonb_agg(jsonb_build_object(
        'currencyCode',currency_code,'outstandingMinor',outstanding,'creditMinor',credit
      ) order by currency_code) from totals),'[]'::jsonb)
    ) from lines
  );
end;
$$;

revoke all on function public.get_operator_receivables_summary() from public,anon;
grant execute on function public.get_operator_receivables_summary() to authenticated;
revoke all on function public.get_resident_balance_summary() from public,anon;
grant execute on function public.get_resident_balance_summary() to authenticated;
revoke all on function public.get_operator_receivable_page(uuid,uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_receivable_page(uuid,uuid,uuid,uuid,integer) to authenticated;

create or replace function public.get_operator_tenancy_ledger(p_organization_id uuid,p_tenancy_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_tenancy public.tenancies%rowtype;
  v_current public.charge_schedules%rowtype;
  v_pending public.charge_schedules%rowtype;
  v_first public.charge_schedules%rowtype;
  v_today date;
  v_can_manage boolean;
  v_lease public.leases%rowtype;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception using errcode='22023',message='INVALID_LEDGER_PAGE_LIMIT';
  end if;
  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id;
  if not found or not (private.has_property_access(v_tenancy.property_id,'finance.read')
    or private.has_property_access(v_tenancy.property_id,'finance.manage')) then
    return null;
  end if;
  v_can_manage := private.has_property_access(v_tenancy.property_id,'finance.manage');
  select l.* into v_lease from public.leases l where l.id=v_tenancy.lease_id and l.organization_id=p_organization_id;
  select s.* into v_current from public.charge_schedules s
  where s.organization_id=p_organization_id and s.tenancy_id=v_tenancy.id and s.charge_type='rent' and s.status='active'
  order by s.starts_on,s.id limit 1;
  select s.* into v_pending from public.charge_schedules s
  where s.organization_id=p_organization_id and s.tenancy_id=v_tenancy.id and s.charge_type='rent' and s.status='active'
    and s.id<>v_current.id
  order by s.starts_on desc,s.id desc limit 1;
  -- The first rent schedule ever created for this tenancy, whatever its state, decides the move-in gap.
  select s.* into v_first from public.charge_schedules s
  where s.organization_id=p_organization_id and s.tenancy_id=v_tenancy.id and s.charge_type='rent'
  order by s.starts_on,s.created_at,s.id limit 1;
  select (now() at time zone p.time_zone)::date into v_today from public.properties p
  where p.organization_id=p_organization_id and p.id=v_tenancy.property_id;

  return (
    with charges as (
      select c.*,coalesce((select sum(a.amount_minor) from public.payment_allocations a
        where a.organization_id=c.organization_id and a.charge_id=c.id and a.reversed_at is null),0) as paid_minor
      from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=v_tenancy.id
    ), page as (
      select * from charges order by due_date desc,created_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'tenancyId',v_tenancy.id,'tenancyStatus',v_tenancy.status,'organizationId',p_organization_id,
      'householdName',h.display_name,'propertyId',p.id,'propertyName',p.name,'unitCode',u.unit_code,'propertyTimeZone',p.time_zone,
      'currencyCode',r.currency_code,'canManage',v_can_manage,
      'leaseStartDate',v_lease.start_date,'leaseEndDate',v_lease.end_date,'monthToMonth',v_lease.id is not null and v_lease.end_date is null,
      'balanceMinor',coalesce((select sum(e.debit_minor-e.credit_minor) from public.journal_entries e
        join public.ledger_accounts a on a.id=e.ledger_account_id
        where e.organization_id=p_organization_id and e.receivable_account_id=v_tenancy.receivable_account_id
          and e.tenancy_id=v_tenancy.id and a.account_code='1100'),0),
      'rent',case when v_current.id is null then null else jsonb_build_object(
        'scheduleId',v_current.id,'amountMinor',v_current.amount_minor,'cadence',v_current.cadence,'dueDay',v_current.due_day,
        'nextRunOn',v_current.next_run_on,'endsOn',v_current.ends_on,
        'changeDates',coalesce(to_jsonb(private.upcoming_schedule_dates(v_current.cadence,v_current.next_run_on,v_current.due_day,6)),'[]'::jsonb)) end,
      'pendingRent',case when v_pending.id is null then null else jsonb_build_object(
        'scheduleId',v_pending.id,'amountMinor',v_pending.amount_minor,'effectiveOn',v_pending.starts_on) end,
      'charges',coalesce((select jsonb_agg(jsonb_build_object(
        'chargeId',c.id,'chargeType',c.charge_type,'description',c.description,'dueDate',c.due_date,
        'amountMinor',c.amount_minor,'paidMinor',c.paid_minor,
        'remainingMinor',case when c.status in ('open','partially_paid') then greatest(c.amount_minor-c.paid_minor,0) else 0 end,
        'status',c.status,'recurring',c.charge_schedule_id is not null,'createdAt',c.created_at,
        'canVoid',v_can_manage and c.status='open' and c.paid_minor=0 and c.charge_type<>'opening_balance'
          and private.reserved_rent_minor(p_organization_id,c.id)=0
      ) order by c.due_date desc,c.created_at desc,c.id desc) from page c),'[]'::jsonb),
      'chargeCount',(select count(*) from charges),
      'possessionStart',v_tenancy.possession_start,
      'recurringCharges',coalesce((select jsonb_agg(jsonb_build_object(
        'scheduleId',s.id,'chargeType',s.charge_type,'description',coalesce(s.description,private.tenant_charge_label(s.charge_type)),
        'amountMinor',s.amount_minor,'cadence',s.cadence,'nextRunOn',s.next_run_on,'endsOn',s.ends_on
      ) order by s.next_run_on,s.created_at,s.id) from public.charge_schedules s
        where s.organization_id=p_organization_id and s.tenancy_id=v_tenancy.id and s.charge_type<>'rent'
          and s.status='active'),'[]'::jsonb),
      'lateFee',case when v_tenancy.late_fee_kind is null then null else jsonb_build_object(
        'kind',v_tenancy.late_fee_kind,'amountMinor',v_tenancy.late_fee_amount_minor,'percentBps',v_tenancy.late_fee_percent_bps,
        'graceDays',v_tenancy.late_fee_grace_days,'effectiveOn',v_tenancy.late_fee_effective_on) end,
      -- Days between move-in and the first scheduled rent, inside one calendar month, with no rent billed for them yet.
      'moveInGap',case when v_can_manage and v_first.id is not null and v_first.cadence='monthly'
          and v_tenancy.possession_start<v_first.starts_on
          and date_trunc('month',v_tenancy.possession_start)=date_trunc('month',v_first.starts_on-1)
          and v_tenancy.possession_start>=v_today-180
          and v_tenancy.status in ('scheduled','active')
          and not exists(select 1 from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=v_tenancy.id
            and c.charge_type='rent' and c.status<>'voided' and c.due_date<v_first.starts_on)
        then jsonb_build_object('from',v_tenancy.possession_start,'through',v_first.starts_on-1,'monthlyRentMinor',v_first.amount_minor)
        else null end
    )
    from public.properties p
    join public.units u on u.organization_id=p_organization_id and u.id=v_tenancy.unit_id
    join public.households h on h.organization_id=p_organization_id and h.id=v_tenancy.household_id
    join public.receivable_accounts r on r.organization_id=p_organization_id and r.id=v_tenancy.receivable_account_id
    where p.organization_id=p_organization_id and p.id=v_tenancy.property_id
  );
end;
$$;

revoke all on function public.get_operator_tenancy_ledger(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_tenancy_ledger(uuid,uuid,integer) to authenticated;

-- Bill a monthly charge other than rent until a chosen end date or until it is ended.
create function public.add_recurring_tenancy_charge(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_charge_type text,
  p_description text,
  p_amount_minor bigint,
  p_first_due_date date,
  p_ends_on date,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_book public.accounting_books%rowtype;
  v_receivable public.receivable_accounts%rowtype;
  v_description text := nullif(regexp_replace(trim(coalesce(p_description,'')),'\s+',' ','g'),'');
  v_today date;
  v_schedule_id uuid := gen_random_uuid();
  v_active_count integer;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if not private.is_recurring_tenant_charge_type(p_charge_type) then
    raise exception using errcode='22023',message='INVALID_RECURRING_CHARGE_TYPE';
  end if;
  if v_description is not null and length(v_description) not between 3 and 120 then
    raise exception using errcode='23514',message='INVALID_CHARGE_DESCRIPTION';
  end if;
  if p_amount_minor is null or p_amount_minor not between 1 and 10000000000 then
    raise exception using errcode='22003',message='INVALID_CHARGE_AMOUNT';
  end if;
  if p_first_due_date is null then raise exception using errcode='22007',message='INVALID_FIRST_DUE_DATE'; end if;
  if p_ends_on is not null and p_ends_on<p_first_due_date then
    raise exception using errcode='22007',message='INVALID_RECURRING_END_DATE';
  end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  select p.* into v_property from public.properties p where p.id=v_tenancy.property_id and p.organization_id=p_organization_id;
  v_today := (now() at time zone v_property.time_zone)::date;
  -- Never back-dated: the generator would bill every missed month at once.
  if p_first_due_date not between v_today and v_today+366 then
    raise exception using errcode='22007',message='INVALID_FIRST_DUE_DATE';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'tenancyId',p_tenancy_id,'chargeType',p_charge_type,'description',v_description,
    'amountMinor',p_amount_minor,'firstDueDate',p_first_due_date,'endsOn',p_ends_on
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='AddRecurringTenancyCharge' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if not private.lock_workspace_open_for_new_work(p_organization_id) then
    raise exception using errcode='55000',message='WORKSPACE_NEW_WORK_UNAVAILABLE';
  end if;
  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id for update;
  if v_tenancy.status not in ('scheduled','active') then
    raise exception using errcode='23514',message='TENANCY_NOT_CHARGEABLE';
  end if;
  select r.* into v_receivable from public.receivable_accounts r
  where r.id=v_tenancy.receivable_account_id and r.organization_id=p_organization_id and r.status='active';
  if not found then raise exception using errcode='23514',message='RECEIVABLE_ACCOUNT_NOT_ACTIVE'; end if;
  select b.* into v_book from public.accounting_books b
  where b.id=v_receivable.accounting_book_id and b.organization_id=p_organization_id and b.status='open';
  if not found then raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN'; end if;
  if v_property.accounting_book_id<>v_book.id or v_book.functional_currency_code<>v_receivable.currency_code then
    raise exception using errcode='23514',message='SCHEDULE_BOOK_CURRENCY_MISMATCH';
  end if;
  select count(*) into v_active_count from public.charge_schedules s
  where s.organization_id=p_organization_id and s.tenancy_id=v_tenancy.id and s.charge_type<>'rent' and s.status='active';
  if v_active_count>=10 then raise exception using errcode='23514',message='RECURRING_CHARGE_LIMIT'; end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'AddRecurringTenancyCharge',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  insert into public.charge_schedules(
    id,organization_id,accounting_book_id,tenancy_id,receivable_account_id,charge_type,description,amount_minor,currency_code,
    cadence,due_day,starts_on,ends_on,next_run_on,status
  ) values (
    v_schedule_id,p_organization_id,v_book.id,v_tenancy.id,v_receivable.id,p_charge_type,v_description,p_amount_minor,
    v_receivable.currency_code,'monthly',extract(day from p_first_due_date)::smallint,p_first_due_date,p_ends_on,p_first_due_date,'active'
  );

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor_id,'user','charge_schedule.created','charge_schedule',v_schedule_id,v_correlation_id,jsonb_build_object(
    'tenancyId',v_tenancy.id,'chargeType',p_charge_type,'description',v_description,'amountMinor',p_amount_minor,
    'currencyCode',v_receivable.currency_code,'cadence','monthly','firstDueDate',p_first_due_date,'endsOn',p_ends_on));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'charge_schedule.created','charge_schedule',v_schedule_id,v_correlation_id,jsonb_build_object(
    'scheduleId',v_schedule_id,'tenancyId',v_tenancy.id,'chargeType',p_charge_type,'amountMinor',p_amount_minor,
    'currencyCode',v_receivable.currency_code,'firstDueDate',p_first_due_date,'endsOn',p_ends_on));

  v_response := jsonb_build_object(
    'scheduleId',v_schedule_id,'tenancyId',v_tenancy.id,'chargeType',p_charge_type,
    'description',coalesce(v_description,private.tenant_charge_label(p_charge_type)),'amountMinor',p_amount_minor,
    'currencyCode',v_receivable.currency_code,'cadence','monthly','firstDueDate',p_first_due_date,'endsOn',p_ends_on,'status','active'
  );
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='charge_schedule',resource_id=v_schedule_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='AddRecurringTenancyCharge' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.add_recurring_tenancy_charge(uuid,uuid,text,text,bigint,date,date,text) from public,anon;
grant execute on function public.add_recurring_tenancy_charge(uuid,uuid,text,text,bigint,date,date,text) to authenticated;

-- Stop a recurring charge other than rent. Charges already billed stay; void them separately.
create function public.end_recurring_tenancy_charge(
  p_organization_id uuid,
  p_schedule_id uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_schedule public.charge_schedules%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  select s.* into v_schedule from public.charge_schedules s where s.id=p_schedule_id and s.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='CHARGE_SCHEDULE_NOT_FOUND'; end if;
  select t.* into v_tenancy from public.tenancies t where t.id=v_schedule.tenancy_id and t.organization_id=p_organization_id;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  -- Rent changes through change_tenancy_rent, renewal or move-out, never here.
  if v_schedule.charge_type='rent' then raise exception using errcode='23514',message='RENT_SCHEDULE_NOT_ENDABLE'; end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'scheduleId',p_schedule_id)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='EndRecurringTenancyCharge' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select s.* into v_schedule from public.charge_schedules s where s.id=p_schedule_id and s.organization_id=p_organization_id for update;
  if v_schedule.status<>'active' then raise exception using errcode='23514',message='RECURRING_CHARGE_NOT_ACTIVE'; end if;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'EndRecurringTenancyCharge',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  update public.charge_schedules set status='ended',next_run_on=null,updated_at=now() where id=v_schedule.id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
  values (p_organization_id,v_actor_id,'user','charge_schedule.ended','charge_schedule',v_schedule.id,v_correlation_id,
    jsonb_build_object('status',v_schedule.status,'nextRunOn',v_schedule.next_run_on),
    jsonb_build_object('status','ended','tenancyId',v_schedule.tenancy_id,'chargeType',v_schedule.charge_type,'amountMinor',v_schedule.amount_minor));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'charge_schedule.ended','charge_schedule',v_schedule.id,v_correlation_id,jsonb_build_object(
    'scheduleId',v_schedule.id,'tenancyId',v_schedule.tenancy_id,'chargeType',v_schedule.charge_type));

  v_response := jsonb_build_object('scheduleId',v_schedule.id,'tenancyId',v_schedule.tenancy_id,'status','ended');
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='charge_schedule',resource_id=v_schedule.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='EndRecurringTenancyCharge' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.end_recurring_tenancy_charge(uuid,uuid,text) from public,anon;
grant execute on function public.end_recurring_tenancy_charge(uuid,uuid,text) to authenticated;

-- Turn a tenancy's late fee rule on, change it, or turn it off (p_kind null). A changed rule applies only to rent
-- due from today, in the property's time zone: a fee is never charged under a rule written after the rent was due.
create function public.set_tenancy_late_fee_rule(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_kind text,
  p_amount_minor bigint,
  p_percent_bps integer,
  p_grace_days integer,
  p_acknowledged boolean,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_tenancy public.tenancies%rowtype;
  v_today date;
  v_changed boolean;
  v_effective_on date;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_kind is null then
    if p_amount_minor is not null or p_percent_bps is not null or p_grace_days is not null then
      raise exception using errcode='22023',message='INVALID_LATE_FEE_RULE';
    end if;
  else
    if p_kind not in ('flat','percent') then raise exception using errcode='22023',message='INVALID_LATE_FEE_RULE'; end if;
    if p_kind='flat' and (p_amount_minor is null or p_amount_minor not between 100 and 100000 or p_percent_bps is not null) then
      raise exception using errcode='22003',message='INVALID_LATE_FEE_AMOUNT';
    end if;
    if p_kind='percent' and (p_percent_bps is null or p_percent_bps not between 1 and 2000 or p_amount_minor is not null) then
      raise exception using errcode='22003',message='INVALID_LATE_FEE_PERCENT';
    end if;
    if p_grace_days is null or p_grace_days not between 0 and 30 then
      raise exception using errcode='22023',message='INVALID_LATE_FEE_GRACE_DAYS';
    end if;
    if p_acknowledged is not true then
      raise exception using errcode='23514',message='LATE_FEE_ACKNOWLEDGEMENT_REQUIRED';
    end if;
  end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'tenancyId',p_tenancy_id,'kind',p_kind,'amountMinor',p_amount_minor,
    'percentBps',p_percent_bps,'graceDays',p_grace_days,'acknowledged',coalesce(p_acknowledged,false)
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetTenancyLateFeeRule' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id for update;
  if p_kind is not null and v_tenancy.status not in ('scheduled','active','notice_given') then
    raise exception using errcode='23514',message='TENANCY_NOT_CHARGEABLE';
  end if;
  select (now() at time zone p.time_zone)::date into v_today from public.properties p
  where p.organization_id=p_organization_id and p.id=v_tenancy.property_id;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'SetTenancyLateFeeRule',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  v_changed := v_tenancy.late_fee_kind is distinct from p_kind
    or v_tenancy.late_fee_amount_minor is distinct from p_amount_minor
    or v_tenancy.late_fee_percent_bps is distinct from p_percent_bps
    or v_tenancy.late_fee_grace_days is distinct from p_grace_days::smallint;
  v_effective_on := case when not v_changed then v_tenancy.late_fee_effective_on when p_kind is null then null else v_today end;
  if v_changed then
    update public.tenancies set late_fee_kind=p_kind,late_fee_amount_minor=p_amount_minor,late_fee_percent_bps=p_percent_bps,
      late_fee_grace_days=p_grace_days::smallint,late_fee_effective_on=v_effective_on,
      late_fee_updated_at=now(),late_fee_updated_by=v_actor_id,updated_at=now()
    where id=v_tenancy.id;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (p_organization_id,v_actor_id,'user','tenancy.late_fee_rule_changed','tenancy',v_tenancy.id,v_correlation_id,
      jsonb_build_object('kind',v_tenancy.late_fee_kind,'amountMinor',v_tenancy.late_fee_amount_minor,
        'percentBps',v_tenancy.late_fee_percent_bps,'graceDays',v_tenancy.late_fee_grace_days,'effectiveOn',v_tenancy.late_fee_effective_on),
      jsonb_build_object('kind',p_kind,'amountMinor',p_amount_minor,'percentBps',p_percent_bps,'graceDays',p_grace_days,
        'effectiveOn',v_effective_on,'localLawConfirmed',p_kind is not null));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'tenancy.late_fee_rule_changed','tenancy',v_tenancy.id,v_correlation_id,jsonb_build_object(
      'tenancyId',v_tenancy.id,'kind',p_kind,'amountMinor',p_amount_minor,'percentBps',p_percent_bps,'graceDays',p_grace_days,
      'effectiveOn',v_effective_on));
  end if;

  v_response := jsonb_build_object('tenancyId',v_tenancy.id,'kind',p_kind,'amountMinor',p_amount_minor,'percentBps',p_percent_bps,
    'graceDays',p_grace_days,'effectiveOn',v_effective_on,'changed',v_changed);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='tenancy',resource_id=v_tenancy.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetTenancyLateFeeRule' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.set_tenancy_late_fee_rule(uuid,uuid,text,bigint,integer,integer,boolean,text) from public,anon;
grant execute on function public.set_tenancy_late_fee_rule(uuid,uuid,text,bigint,integer,integer,boolean,text) to authenticated;

-- One late fee per late rent charge, the day after due date + grace days where the property stands. The charge row
-- is locked before its balance is read, so a payment saved at the same moment either lands first (and no fee is
-- owed) or waits for the fee. Rows another transaction holds are left for the next hourly run.
create function public.assess_due_late_fees(p_at timestamptz, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '750ms'
as $$
declare
  v_at timestamptz := coalesce(p_at,now());
  v_row record;
  v_charge public.charges%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_book public.accounting_books%rowtype;
  v_receivable public.receivable_accounts%rowtype;
  v_local_date date;
  v_outstanding bigint;
  v_fee bigint;
  v_posted jsonb;
  v_fee_ids uuid[] := '{}'::uuid[];
  v_skipped integer := 0;
  v_failed uuid[] := '{}'::uuid[];
begin
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception using errcode='23514',message='INVALID_LATE_FEE_BATCH_SIZE';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('crecy:assess_due_late_fees',0)) then
    return jsonb_build_object('evaluatedAt',v_at,'postedCount',0,'skippedCount',0,'feeChargeIds','[]'::jsonb,'failedChargeIds','[]'::jsonb,'busy',true);
  end if;

  for v_row in
    select c.id as charge_id,c.organization_id,c.tenancy_id
    from public.charges c
    join public.tenancies t on t.organization_id=c.organization_id and t.id=c.tenancy_id
    join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    join private.workspace_work_admission a on a.organization_id=c.organization_id and a.allows_new_work
    where c.charge_type='rent' and c.status in ('open','partially_paid')
      and t.late_fee_kind is not null and t.status in ('active','notice_given')
      and c.due_date>=t.late_fee_effective_on
      and coalesce(private.is_known_time_zone(p.time_zone),false)
      and c.due_date+t.late_fee_grace_days<private.operational_date(p.time_zone,v_at)
      and not exists(select 1 from public.charges f where f.late_fee_for_charge_id=c.id)
    order by c.due_date,c.id
    limit p_limit
  loop
    begin
      if not private.lock_workspace_open_for_new_work(v_row.organization_id) then
        v_skipped := v_skipped+1;
        continue;
      end if;
      select c.* into v_charge from public.charges c
      where c.id=v_row.charge_id and c.organization_id=v_row.organization_id for update;
      select t.* into v_tenancy from public.tenancies t where t.id=v_row.tenancy_id and t.organization_id=v_row.organization_id;
      select p.* into v_property from public.properties p
      where p.id=v_tenancy.property_id and p.organization_id=v_row.organization_id;
      v_local_date := private.operational_date(v_property.time_zone,v_at);
      -- Everything the candidate query checked, again, now that the charge is locked.
      if v_tenancy.late_fee_kind is null or v_tenancy.status not in ('active','notice_given')
        or v_charge.status not in ('open','partially_paid') or v_charge.charge_type<>'rent'
        or v_charge.due_date<v_tenancy.late_fee_effective_on
        or v_charge.due_date+v_tenancy.late_fee_grace_days>=v_local_date
        or exists(select 1 from public.charges f where f.late_fee_for_charge_id=v_charge.id)
        -- Money the household paid that staff have not applied yet: never fine someone whose payment is waiting.
        or exists(select 1 from public.payments pay
          where pay.organization_id=v_charge.organization_id and pay.tenancy_id=v_charge.tenancy_id
            and private.payment_unapplied_minor(pay.organization_id,pay.id)>0) then
        v_skipped := v_skipped+1;
        continue;
      end if;
      v_outstanding := v_charge.amount_minor
        -coalesce((select sum(pa.amount_minor) from public.payment_allocations pa
          where pa.organization_id=v_charge.organization_id and pa.charge_id=v_charge.id and pa.reversed_at is null),0)
        -private.reserved_rent_minor(v_charge.organization_id,v_charge.id);
      if v_outstanding<=0 then
        v_skipped := v_skipped+1;
        continue;
      end if;
      v_fee := case v_tenancy.late_fee_kind when 'flat' then v_tenancy.late_fee_amount_minor
        else round(v_charge.amount_minor::numeric*v_tenancy.late_fee_percent_bps/10000)::bigint end;
      select r.* into v_receivable from public.receivable_accounts r
      where r.id=v_tenancy.receivable_account_id and r.organization_id=v_row.organization_id and r.status='active';
      if not found or v_fee<=0 then
        v_skipped := v_skipped+1;
        continue;
      end if;
      select b.* into v_book from public.accounting_books b
      where b.id=v_receivable.accounting_book_id and b.organization_id=v_row.organization_id and b.status='open';
      if not found or v_property.accounting_book_id<>v_book.id or v_book.functional_currency_code<>v_receivable.currency_code then
        v_skipped := v_skipped+1;
        continue;
      end if;

      v_posted := private.post_tenant_charge(v_tenancy,v_property,v_book,v_receivable,'late_fee',
        'Late fee: rent due '||to_char(v_charge.due_date,'Mon FMDD, YYYY'),v_fee,v_local_date,null,gen_random_uuid(),
        jsonb_build_object('source','late_fee_rule','lateChargeId',v_charge.id,'ruleKind',v_tenancy.late_fee_kind,
          'graceDays',v_tenancy.late_fee_grace_days));
      update public.charges set late_fee_for_charge_id=v_charge.id
      where id=(v_posted->>'chargeId')::uuid and organization_id=v_row.organization_id;
      v_fee_ids := array_append(v_fee_ids,(v_posted->>'chargeId')::uuid);
    exception
      when lock_not_available then
        v_skipped := v_skipped+1;
      -- One charge that cannot be booked must not stop every later fee: its work is rolled back,
      -- it is reported, and the next run tries it again.
      when others then
        v_failed := array_append(v_failed,v_row.charge_id);
    end;
  end loop;

  return jsonb_build_object('evaluatedAt',v_at,'postedCount',cardinality(v_fee_ids),'skippedCount',v_skipped,
    'feeChargeIds',to_jsonb(v_fee_ids),'failedChargeIds',to_jsonb(v_failed));
end;
$$;
revoke all on function public.assess_due_late_fees(timestamptz,integer) from public,anon,authenticated;
grant execute on function public.assess_due_late_fees(timestamptz,integer) to service_role;

commit;

