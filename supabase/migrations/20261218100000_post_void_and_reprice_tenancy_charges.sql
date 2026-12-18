begin;

-- One-off charges, voids and month-to-month rent changes.
--
-- Until now the only way a resident could owe money was the recurring rent schedule (plus an
-- opening balance). A late fee, a utility bill-back, damages after move-out, a prorated first
-- month, a rent charge posted by mistake, or a rent increase on a month-to-month tenancy all had
-- no path. Every way of paying (manual payment, the resident Stripe session, unapplied cash,
-- write-off) already allocates against public.charges, so each new path only has to create or
-- retire a charge and its balanced journal; nothing downstream changes.
--
--   post_tenancy_charge   DR 1100 receivable / CR 4000 (rent) or 4200 (other tenant income)
--   void_tenancy_charge   the exact reverse of the charge's own income leg, dated today, and,
--                         optionally, a smaller replacement charge in the same transaction
--   change_tenancy_rent   month-to-month only: the current rent schedule stops the day before a
--                         future billing date and a new schedule starts on it
--
-- Postings are dated today in the property's time zone, never back-dated, so an owner statement
-- that is already finalized never changes underneath its owner; a correction shows up in the
-- period it was made, as it would on paper.

create function private.tenant_charge_income_account(p_charge_type text)
returns text language sql immutable set search_path = '' as $$
  select case when p_charge_type='rent' then '4000' else '4200' end
$$;
revoke all on function private.tenant_charge_income_account(text) from public,anon,authenticated,service_role;

create function private.is_tenant_charge_type(p_charge_type text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_charge_type in ('rent','late_fee','utility','parking','pet_fee','damage','cleaning','other'),false)
$$;
revoke all on function private.is_tenant_charge_type(text) from public,anon,authenticated,service_role;

-- Posts one charge and its balanced journal, with the audit row and the charge.posted event.
-- Callers own authorization, idempotency, locking and the workspace fence.
create function private.post_tenant_charge(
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
  values (p_book.organization_id,p_actor_id,'user','charge.posted','charge',v_charge_id,p_correlation_id,jsonb_build_object(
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

create function public.post_tenancy_charge(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_charge_type text,
  p_description text,
  p_amount_minor bigint,
  p_due_date date,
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
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_posted jsonb;
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if not private.is_tenant_charge_type(p_charge_type) then
    raise exception using errcode='22023',message='INVALID_CHARGE_TYPE';
  end if;
  if v_description is null or length(v_description) not between 3 and 240 then
    raise exception using errcode='23514',message='INVALID_CHARGE_DESCRIPTION';
  end if;
  if p_amount_minor is null or p_amount_minor not between 1 and 10000000000 then
    raise exception using errcode='22003',message='INVALID_CHARGE_AMOUNT';
  end if;
  if p_due_date is null then raise exception using errcode='22007',message='INVALID_CHARGE_DUE_DATE'; end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  select p.* into v_property from public.properties p where p.id=v_tenancy.property_id and p.organization_id=p_organization_id;
  v_today := (now() at time zone v_property.time_zone)::date;
  if p_due_date not between v_today-366 and v_today+366 then
    raise exception using errcode='22007',message='INVALID_CHARGE_DUE_DATE';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'tenancyId',p_tenancy_id,'chargeType',p_charge_type,'description',v_description,
    'amountMinor',p_amount_minor,'dueDate',p_due_date
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='PostTenancyCharge' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if not private.lock_workspace_open_for_new_work(p_organization_id) then
    raise exception using errcode='55000',message='WORKSPACE_NEW_WORK_UNAVAILABLE';
  end if;
  perform 1 from public.tenancies t where t.id=v_tenancy.id for update;
  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id;
  if v_tenancy.status not in ('scheduled','active','notice_given','move_out_in_progress','closed') then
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

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'PostTenancyCharge',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  v_posted := private.post_tenant_charge(v_tenancy,v_property,v_book,v_receivable,p_charge_type,v_description,p_amount_minor,
    p_due_date,v_actor_id,v_correlation_id,jsonb_build_object('source','operator'));

  v_response := jsonb_build_object(
    'chargeId',v_posted->>'chargeId','tenancyId',v_tenancy.id,'chargeType',p_charge_type,'description',v_description,
    'dueDate',p_due_date,'amountMinor',p_amount_minor,'currencyCode',v_receivable.currency_code,
    'journalTransactionId',v_posted->>'journalTransactionId','status','open'
  );
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='charge',resource_id=(v_posted->>'chargeId')::uuid,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='PostTenancyCharge' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.post_tenancy_charge(uuid,uuid,text,text,bigint,date,text) from public,anon;
grant execute on function public.post_tenancy_charge(uuid,uuid,text,text,bigint,date,text) to authenticated;

create function public.void_tenancy_charge(
  p_organization_id uuid,
  p_charge_id uuid,
  p_reason text,
  p_replacement_amount_minor bigint,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_charge public.charges%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_book public.accounting_books%rowtype;
  v_receivable public.receivable_accounts%rowtype;
  v_reason text := nullif(regexp_replace(trim(coalesce(p_reason,'')),'\s+',' ','g'),'');
  v_income_leg public.journal_entries%rowtype;
  v_income_legs integer;
  v_ar_account_id uuid;
  v_void_transaction_id uuid := gen_random_uuid();
  v_replacement jsonb;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if v_reason is null or length(v_reason) not between 3 and 1000 then
    raise exception using errcode='23514',message='INVALID_VOID_REASON';
  end if;
  if p_replacement_amount_minor is not null and p_replacement_amount_minor<1 then
    raise exception using errcode='22003',message='INVALID_REPLACEMENT_AMOUNT';
  end if;

  select c.* into v_charge from public.charges c where c.id=p_charge_id and c.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='CHARGE_NOT_FOUND'; end if;
  select t.* into v_tenancy from public.tenancies t where t.id=v_charge.tenancy_id and t.organization_id=p_organization_id;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  select p.* into v_property from public.properties p where p.id=v_tenancy.property_id and p.organization_id=p_organization_id;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'chargeId',p_charge_id,'reason',v_reason,'replacementAmountMinor',p_replacement_amount_minor
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='VoidTenancyCharge' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  -- After the replay short-circuit: a replay finds the charge already voided.
  select c.* into v_charge from public.charges c where c.id=p_charge_id and c.organization_id=p_organization_id for update;
  if v_charge.status<>'open' or v_charge.voided_by_transaction_id is not null then
    raise exception using errcode='23514',message='CHARGE_NOT_VOIDABLE';
  end if;
  if v_charge.charge_type='opening_balance' then
    raise exception using errcode='23514',message='OPENING_BALANCE_NOT_VOIDABLE';
  end if;
  if exists(select 1 from public.payment_allocations a where a.organization_id=p_organization_id and a.charge_id=v_charge.id and a.reversed_at is null) then
    raise exception using errcode='23514',message='CHARGE_HAS_PAYMENTS';
  end if;
  if private.reserved_rent_minor(p_organization_id,v_charge.id)>0 then
    raise exception using errcode='23514',message='PAYMENT_RESERVATION_CONFLICT';
  end if;
  if p_replacement_amount_minor is not null and p_replacement_amount_minor>=v_charge.amount_minor then
    raise exception using errcode='22003',message='REPLACEMENT_NOT_LOWER';
  end if;

  select r.* into v_receivable from public.receivable_accounts r
  where r.id=v_charge.receivable_account_id and r.organization_id=p_organization_id and r.status='active';
  if not found then raise exception using errcode='23514',message='RECEIVABLE_ACCOUNT_NOT_ACTIVE'; end if;
  select b.* into v_book from public.accounting_books b
  where b.id=v_charge.accounting_book_id and b.organization_id=p_organization_id and b.status='open';
  if not found then raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN'; end if;

  -- Reverse the charge's own income leg, whatever account it used. A charge journal has exactly one.
  select count(*) into v_income_legs from public.journal_entries e
  where e.journal_transaction_id=v_charge.journal_transaction_id and e.credit_minor>0;
  select e.* into v_income_leg from public.journal_entries e
  where e.journal_transaction_id=v_charge.journal_transaction_id and e.credit_minor>0 limit 1;
  if v_income_legs<>1 or v_income_leg.credit_minor<>v_charge.amount_minor then
    raise exception using errcode='23514',message='CHARGE_NOT_VOIDABLE',detail='journal shape';
  end if;
  select a.id into v_ar_account_id from public.ledger_accounts a
  where a.accounting_book_id=v_book.id and a.account_code='1100' and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'VoidTenancyCharge',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  insert into public.journal_transactions(
    id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,
    idempotency_key,currency_code,correlation_id,reversal_of_transaction_id,created_by,metadata
  ) values (
    v_void_transaction_id,p_organization_id,v_book.operating_entity_id,v_book.id,'charge_void',
    (now() at time zone v_property.time_zone)::date,'charge',v_charge.id,'charge-void:'||v_charge.id,
    v_charge.currency_code,v_correlation_id,v_charge.journal_transaction_id,v_actor_id,
    jsonb_build_object('tenancyId',v_tenancy.id,'chargeId',v_charge.id,'reason',v_reason)
  );
  insert into public.journal_entries(
    journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
  ) values (
    v_void_transaction_id,p_organization_id,v_book.id,v_income_leg.ledger_account_id,v_charge.amount_minor,
    coalesce(v_income_leg.property_id,v_property.id),coalesce(v_income_leg.unit_id,v_tenancy.unit_id),v_tenancy.id,v_receivable.id,
    left('Void: '||v_charge.description,240)
  );
  insert into public.journal_entries(
    journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
  ) values (
    v_void_transaction_id,p_organization_id,v_book.id,v_ar_account_id,v_charge.amount_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,
    'Charge voided'
  );
  update public.charges set status='voided',voided_by_transaction_id=v_void_transaction_id where id=v_charge.id;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,before_data,after_data)
  values (p_organization_id,v_actor_id,'user','charge.voided','charge',v_charge.id,v_correlation_id,v_reason,
    jsonb_build_object('status',v_charge.status,'amountMinor',v_charge.amount_minor),
    jsonb_build_object('status','voided','tenancyId',v_tenancy.id,'voidTransactionId',v_void_transaction_id,
      'replacementAmountMinor',p_replacement_amount_minor));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'charge.voided','charge',v_charge.id,v_correlation_id,jsonb_build_object(
    'chargeId',v_charge.id,'tenancyId',v_tenancy.id,'amountMinor',v_charge.amount_minor,'currency',v_charge.currency_code,
    'voidTransactionId',v_void_transaction_id,'replacementAmountMinor',p_replacement_amount_minor));

  if p_replacement_amount_minor is not null then
    v_replacement := private.post_tenant_charge(v_tenancy,v_property,v_book,v_receivable,v_charge.charge_type,v_charge.description,
      p_replacement_amount_minor,v_charge.due_date,v_actor_id,v_correlation_id,
      jsonb_build_object('source','operator','replacesChargeId',v_charge.id));
  end if;

  v_response := jsonb_build_object(
    'chargeId',v_charge.id,'tenancyId',v_tenancy.id,'status','voided','voidTransactionId',v_void_transaction_id,
    'voidedAmountMinor',v_charge.amount_minor,'currencyCode',v_charge.currency_code,
    'replacementChargeId',v_replacement->>'chargeId','replacementAmountMinor',p_replacement_amount_minor
  );
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='charge',resource_id=v_charge.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='VoidTenancyCharge' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.void_tenancy_charge(uuid,uuid,text,bigint,text) from public,anon;
grant execute on function public.void_tenancy_charge(uuid,uuid,text,bigint,text) to authenticated;

-- The next billing dates of a schedule, starting at its next run. Empty for custom cadence.
create function private.upcoming_schedule_dates(p_cadence text,p_next_run_on date,p_due_day smallint,p_count integer)
returns date[] language plpgsql immutable set search_path = '' as $$
declare
  v_dates date[] := array[]::date[];
  v_next date := p_next_run_on;
begin
  if p_cadence='custom' then return v_dates; end if;
  while v_next is not null and coalesce(array_length(v_dates,1),0)<least(greatest(coalesce(p_count,0),0),60) loop
    v_dates := array_append(v_dates,v_next);
    v_next := private.next_charge_run_on(p_cadence,v_next,p_due_day);
  end loop;
  return v_dates;
end;
$$;
revoke all on function private.upcoming_schedule_dates(text,date,smallint,integer) from public,anon,authenticated,service_role;

create function public.change_tenancy_rent(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_new_amount_minor bigint,
  p_effective_on date,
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
  v_lease public.leases%rowtype;
  v_current public.charge_schedules%rowtype;
  v_pending public.charge_schedules%rowtype;
  v_new_schedule_id uuid := gen_random_uuid();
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
  if p_new_amount_minor is null or p_new_amount_minor not between 1 and 10000000000 then
    raise exception using errcode='22003',message='INVALID_RENT_AMOUNT';
  end if;
  if p_effective_on is null then raise exception using errcode='22007',message='INVALID_RENT_EFFECTIVE_DATE'; end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'tenancyId',p_tenancy_id,'newAmountMinor',p_new_amount_minor,'effectiveOn',p_effective_on
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='ChangeTenancyRent' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if not private.lock_workspace_open_for_new_work(p_organization_id) then
    raise exception using errcode='55000',message='WORKSPACE_NEW_WORK_UNAVAILABLE';
  end if;
  -- The same row locks the recurring charge worker takes, so a run cannot bill between the read and the write.
  perform 1 from public.charge_schedules s
  where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id order by s.id for update;
  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id for update;
  if v_tenancy.status<>'active' then raise exception using errcode='23514',message='TENANCY_NOT_ACTIVE'; end if;
  select l.* into v_lease from public.leases l where l.id=v_tenancy.lease_id and l.organization_id=p_organization_id;
  -- A fixed-term lease fixes the rent for its term; a different rent is a renewal.
  if v_lease.id is null or v_lease.end_date is not null then
    raise exception using errcode='23514',message='RENT_CHANGE_REQUIRES_RENEWAL';
  end if;

  select count(*) into v_active_count from public.charge_schedules s
  where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id and s.charge_type='rent' and s.status='active';
  if v_active_count not between 1 and 2 then raise exception using errcode='23514',message='RENT_SCHEDULE_NOT_FOUND'; end if;
  select s.* into v_current from public.charge_schedules s
  where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id and s.charge_type='rent' and s.status='active'
  order by s.starts_on,s.id limit 1;
  if v_active_count=2 then
    select s.* into v_pending from public.charge_schedules s
    where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id and s.charge_type='rent' and s.status='active'
    order by s.starts_on desc,s.id desc limit 1;
    -- Only a change that has not billed yet can be replaced.
    if exists(select 1 from public.charges c where c.charge_schedule_id=v_pending.id) then
      raise exception using errcode='23514',message='RENT_CHANGE_STATE_CONFLICT';
    end if;
  end if;
  if v_current.cadence='custom' or v_current.next_run_on is null then
    raise exception using errcode='23514',message='RENT_CHANGE_UNSUPPORTED_SCHEDULE';
  end if;
  -- The new rent starts on a future billing date of the current schedule, never on a period already billed.
  if not p_effective_on=any(private.upcoming_schedule_dates(v_current.cadence,v_current.next_run_on,v_current.due_day,24)) then
    raise exception using errcode='22007',message='RENT_CHANGE_DATE_NOT_BILLING_DATE';
  end if;
  if p_new_amount_minor=v_current.amount_minor and v_pending.id is null then
    raise exception using errcode='23514',message='RENT_UNCHANGED';
  end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'ChangeTenancyRent',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  if v_pending.id is not null then
    update public.charge_schedules set status='ended',next_run_on=null,ends_on=greatest(starts_on,p_effective_on-1),updated_at=now()
    where id=v_pending.id;
  end if;

  if p_new_amount_minor=v_current.amount_minor then
    -- Same as today's rent: cancelling the planned change is all there is to do.
    update public.charge_schedules set ends_on=null,updated_at=now() where id=v_current.id;
    v_new_schedule_id := null;
  else
    insert into public.charge_schedules(
      id,organization_id,accounting_book_id,tenancy_id,receivable_account_id,charge_type,amount_minor,currency_code,
      cadence,due_day,starts_on,ends_on,next_run_on,status
    ) values (
      v_new_schedule_id,p_organization_id,v_current.accounting_book_id,v_tenancy.id,v_current.receivable_account_id,'rent',
      p_new_amount_minor,v_current.currency_code,v_current.cadence,v_current.due_day,p_effective_on,null,p_effective_on,'active'
    );
    if p_effective_on=v_current.next_run_on then
      update public.charge_schedules set status='ended',next_run_on=null,ends_on=greatest(starts_on,p_effective_on-1),updated_at=now()
      where id=v_current.id;
    else
      update public.charge_schedules set ends_on=p_effective_on-1,updated_at=now() where id=v_current.id;
    end if;
  end if;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
  values (p_organization_id,v_actor_id,'user','tenancy.rent_changed','tenancy',v_tenancy.id,v_correlation_id,
    jsonb_build_object('scheduleId',v_current.id,'amountMinor',v_current.amount_minor,'pendingScheduleId',v_pending.id,
      'pendingAmountMinor',v_pending.amount_minor),
    jsonb_build_object('scheduleId',v_new_schedule_id,'amountMinor',p_new_amount_minor,'effectiveOn',p_effective_on));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'tenancy.rent_changed','tenancy',v_tenancy.id,v_correlation_id,jsonb_build_object(
    'tenancyId',v_tenancy.id,'previousAmountMinor',v_current.amount_minor,'newAmountMinor',p_new_amount_minor,
    'currency',v_current.currency_code,'effectiveOn',p_effective_on,'scheduleId',v_new_schedule_id));

  v_response := jsonb_build_object(
    'tenancyId',v_tenancy.id,'previousScheduleId',v_current.id,'scheduleId',v_new_schedule_id,
    'previousAmountMinor',v_current.amount_minor,'newAmountMinor',p_new_amount_minor,'effectiveOn',p_effective_on,
    'currencyCode',v_current.currency_code
  );
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='tenancy',resource_id=v_tenancy.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='ChangeTenancyRent' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.change_tenancy_rent(uuid,uuid,bigint,date,text) from public,anon;
grant execute on function public.change_tenancy_rent(uuid,uuid,bigint,date,text) to authenticated;

-- One tenancy's money at a glance: who, balance, rent, and its charges newest first.
create function public.get_operator_tenancy_ledger(p_organization_id uuid,p_tenancy_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_tenancy public.tenancies%rowtype;
  v_current public.charge_schedules%rowtype;
  v_pending public.charge_schedules%rowtype;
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
      'chargeCount',(select count(*) from charges)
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

-- Residents hear about every new charge, not just rent. Rent keeps its own wording (the trigger in
-- 20261218090000); this one covers everything else. Never for a back-dated charge.
create function private.queue_tenant_charge_notification()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  v_charge record;
  v_recipient record;
begin
  begin
    select c.id,c.tenancy_id,c.amount_minor,c.currency_code,c.due_date,c.description,c.charge_type into v_charge
    from public.charges c
    where c.organization_id=new.organization_id and c.id=new.aggregate_id
      and c.charge_type not in ('rent','opening_balance') and c.due_date>=current_date-3;
    if found then
      for v_recipient in select * from private.tenancy_resident_recipients(new.organization_id,v_charge.tenancy_id) loop
        perform private.queue_operational_email(new.organization_id,'payment_charge_added',v_recipient.user_id,v_recipient.locale,
          jsonb_build_object('amountMinor',v_charge.amount_minor,'currencyCode',v_charge.currency_code,'dueDate',v_charge.due_date,
            'description',v_charge.description,'chargeType',v_charge.charge_type),
          'ops:'||new.id::text||':'||v_recipient.user_id::text);
      end loop;
    end if;
  exception when others then
    raise warning 'OPERATIONAL_NOTIFICATION_SKIPPED %: %',new.event_type,sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function private.queue_tenant_charge_notification() from public,anon,authenticated,service_role;
create trigger queue_tenant_charge_notification after insert on private.outbox_events
  for each row when (new.event_type='charge.posted')
  execute function private.queue_tenant_charge_notification();

commit;
