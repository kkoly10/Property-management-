begin;

alter table public.payment_attempts add column failed_at timestamptz;
create index payment_attempts_rent_reservations_idx on public.payment_attempts
  using gin (allocation_preference jsonb_path_ops)
  where provider_status in ('creating','open','complete','processing');

-- A returned episode has a separate financial access decision. Use the named
-- resident identity and their responsibility at handback, within that episode.
-- General document, communication and occupancy authorization is unaffected.
create function private.can_access_tenancy_finances(p_tenancy_id uuid, p_user_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.tenancies t
    join public.household_members hm
      on hm.organization_id=t.organization_id and hm.household_id=t.household_id
    join public.user_relationships ur on ur.organization_id=t.organization_id
      and ur.relationship_type='resident_person' and ur.relationship_id=hm.person_id
      and ur.user_id=p_user_id and ur.status='active'
    left join private.tenancy_closeouts co
      on co.organization_id=t.organization_id and co.tenancy_id=t.id and co.state='returned'
    where t.id=p_tenancy_id and (
      (t.status<>'closed' and hm.starts_on<=current_date and (hm.ends_on is null or hm.ends_on>=current_date))
      or (t.status='closed' and hm.is_financially_responsible
        and co.returned_on>=t.possession_start and hm.starts_on<=co.returned_on
        and (hm.ends_on is null or hm.ends_on>=co.returned_on))
    )
  );
$$;
revoke all on function private.can_access_tenancy_finances(uuid,uuid) from public,anon,authenticated,service_role;

-- Callers checking a command also lock its target charges in ascending order.
create function private.reserved_rent_minor(p_organization_id uuid, p_charge_id uuid)
returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum((preference->>'amountMinor')::bigint),0)::bigint
  from public.payment_attempts attempt
  join public.payments p on p.organization_id=attempt.organization_id and p.id=attempt.payment_id
  cross join lateral jsonb_array_elements(attempt.allocation_preference) preference
  where attempt.organization_id=p_organization_id
    and p.status in ('created','pending')
    and attempt.provider_status in ('creating','open','complete','processing')
    and (attempt.provider_status<>'creating' or attempt.expires_at>now())
    and attempt.allocation_preference @> jsonb_build_array(jsonb_build_object('chargeId',p_charge_id::text))
    and preference->>'chargeId'=p_charge_id::text;
$$;
revoke all on function private.reserved_rent_minor(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.record_manual_payment(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_source text,
  p_amount_minor bigint,
  p_currency_code char(3),
  p_received_at timestamptz,
  p_reason text,
  p_evidence_document_id uuid,
  p_allocations jsonb,
  p_external_reference text,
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
  v_previous private.idempotency_records%rowtype;
  v_canonical_allocations jsonb;
  v_request_hash text;
  v_evidence_threshold bigint;
  v_external_reference text := nullif(trim(coalesce(p_external_reference,'')),'');
  v_payment_id uuid := gen_random_uuid();
  v_receipt_document_id uuid := gen_random_uuid();
  v_journal_transaction_id uuid := gen_random_uuid();
  v_cash_account_id uuid;
  v_ar_account_id uuid;
  v_cash_account_code text;
  v_cash_account_name text;
  v_public_reference text;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
  v_allocation record;
  v_allocation_count integer;
  v_allocation_sum bigint;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_source not in ('cash','external_bank_transfer','check','other_manual') then
    raise exception using errcode='23514',message='INVALID_PAYMENT_SOURCE';
  end if;
  if p_amount_minor is null or p_amount_minor not between 1 and 9007199254740991 then
    raise exception using errcode='22003',message='INVALID_PAYMENT_AMOUNT';
  end if;
  if p_currency_code not in ('USD','CAD','MXN') then raise exception using errcode='23514',message='INVALID_CURRENCY'; end if;
  if p_received_at is null or p_received_at>now()+interval '5 minutes' then raise exception using errcode='22007',message='INVALID_RECEIVED_AT'; end if;
  if length(trim(coalesce(p_reason,''))) not between 3 and 1000 then raise exception using errcode='23514',message='PAYMENT_REASON_REQUIRED'; end if;
  if v_external_reference is not null and length(v_external_reference)>160 then raise exception using errcode='22001',message='EXTERNAL_REFERENCE_TOO_LONG'; end if;
  if jsonb_typeof(p_allocations)<>'array' or jsonb_array_length(p_allocations) not between 1 and 100 then
    raise exception using errcode='23514',message='INVALID_ALLOCATIONS';
  end if;
  if exists(
    select 1 from jsonb_array_elements(p_allocations) a
    where jsonb_typeof(a)<>'object' or coalesce(a->>'chargeId','')=''
      or coalesce(a->>'amountMinor','') !~ '^[1-9][0-9]*$'
      or (a->>'amountMinor')::numeric>9007199254740991
  ) then raise exception using errcode='23514',message='INVALID_ALLOCATIONS'; end if;
  begin
    select jsonb_agg(jsonb_build_object('chargeId',x.charge_id,'amountMinor',x.amount_minor) order by x.charge_id),count(*),sum(x.amount_minor)
      into v_canonical_allocations,v_allocation_count,v_allocation_sum
    from (
      select (a->>'chargeId')::uuid as charge_id,(a->>'amountMinor')::bigint as amount_minor
      from jsonb_array_elements(p_allocations) a
    ) x;
  exception when invalid_text_representation then
    raise exception using errcode='22P02',message='INVALID_ALLOCATION_CHARGE_ID';
  end;
  if (select count(distinct (a->>'chargeId')::uuid) from jsonb_array_elements(p_allocations) a)<>v_allocation_count then
    raise exception using errcode='23505',message='DUPLICATE_ALLOCATION_CHARGE';
  end if;
  if v_allocation_sum<>p_amount_minor then raise exception using errcode='23514',message='ALLOCATION_TOTAL_MISMATCH'; end if;

  select t.* into v_tenancy from public.tenancies t
  where t.id=p_tenancy_id and t.organization_id=p_organization_id and t.status in ('active','notice_given','move_out_in_progress','closed');
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  select p.* into v_property from public.properties p where p.id=v_tenancy.property_id and p.organization_id=p_organization_id;
  select r.* into v_receivable from public.receivable_accounts r
  where r.id=v_tenancy.receivable_account_id and r.organization_id=p_organization_id and r.status='active';
  if not found then raise exception using errcode='23514',message='RECEIVABLE_ACCOUNT_NOT_ACTIVE'; end if;
  select b.* into v_book from public.accounting_books b
  where b.id=v_receivable.accounting_book_id and b.organization_id=p_organization_id and b.status='open';
  if not found then raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN'; end if;
  if p_currency_code<>v_book.functional_currency_code or p_currency_code<>v_receivable.currency_code then
    raise exception using errcode='23514',message='PAYMENT_CURRENCY_MISMATCH';
  end if;

  select case
    when coalesce(o.settings->>'manual_payment_evidence_threshold_minor','')~'^[0-9]+$'
      then (o.settings->>'manual_payment_evidence_threshold_minor')::bigint
    else 0 end
  into v_evidence_threshold from public.organizations o where o.id=p_organization_id;
  if p_amount_minor>v_evidence_threshold and p_evidence_document_id is null then
    raise exception using errcode='23514',message='PAYMENT_EVIDENCE_REQUIRED';
  end if;
  if p_evidence_document_id is not null and not exists(
    select 1 from public.documents d
    where d.id=p_evidence_document_id and d.organization_id=p_organization_id and d.status='active'
      and (d.property_id is null or d.property_id=v_property.id)
      and (d.unit_id is null or d.unit_id=v_tenancy.unit_id)
      and (d.tenancy_id is null or d.tenancy_id=v_tenancy.id)
      and exists(select 1 from public.document_versions dv where dv.document_id=d.id and dv.organization_id=d.organization_id and dv.upload_status='clean')
  ) then raise exception using errcode='23514',message='PAYMENT_EVIDENCE_NOT_READY'; end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'tenancyId',p_tenancy_id,'source',p_source,'amountMinor',p_amount_minor,
    'currencyCode',p_currency_code,'receivedAt',p_received_at,'reason',trim(p_reason),'evidenceDocumentId',p_evidence_document_id,
    'allocations',v_canonical_allocations,'externalReference',v_external_reference
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',p_organization_id,v_actor_id,'RecordManualPayment',p_idempotency_key
  ),0));
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='RecordManualPayment' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  perform c.id from public.charges c
  join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
  order by c.id for update;
  if (
    select count(*) from public.charges c
    join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
    where c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id and c.accounting_book_id=v_book.id
      and c.receivable_account_id=v_receivable.id and c.currency_code=p_currency_code and c.status in ('open','partially_paid')
  )<>v_allocation_count then raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE'; end if;
  if exists(
    select 1 from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
    join public.charges c on c.id=a."chargeId"
    left join lateral (
      select coalesce(sum(pa.amount_minor),0) as allocated_minor from public.payment_allocations pa
      where pa.charge_id=c.id and pa.reversed_at is null
    ) totals on true
    where a."amountMinor">c.amount_minor-totals.allocated_minor
  ) then raise exception using errcode='23514',message='CHARGE_OVERALLOCATED'; end if;
  if exists(
    select 1 from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
    join public.charges c on c.id=a."chargeId"
    left join lateral (
      select coalesce(sum(pa.amount_minor),0) as allocated_minor from public.payment_allocations pa
      where pa.charge_id=c.id and pa.reversed_at is null
    ) totals on true
    where a."amountMinor">c.amount_minor-totals.allocated_minor-private.reserved_rent_minor(p_organization_id,c.id)
  ) then raise exception using errcode='23514',message='PAYMENT_RESERVATION_CONFLICT'; end if;
  if v_external_reference is not null and exists(
    select 1 from public.payments p where p.organization_id=p_organization_id and p.payment_source=p_source
      and lower(p.manual_external_reference)=lower(v_external_reference)
  ) then raise exception using errcode='23505',message='DUPLICATE_EXTERNAL_REFERENCE'; end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'RecordManualPayment',p_idempotency_key,v_request_hash,now()+interval '24 hours');
  v_public_reference := 'PAY-'||upper(substr(replace(v_payment_id::text,'-',''),1,12));
  insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,source,status,operator_supplied_unverified,created_by)
  values (v_receipt_document_id,p_organization_id,v_property.id,v_tenancy.unit_id,v_tenancy.id,'payment_receipt','Receipt '||v_public_reference,'system_generated','active',false,v_actor_id);

  v_cash_account_code := case p_source when 'cash' then '1000' when 'check' then '1010' when 'external_bank_transfer' then '1020' else '1090' end;
  v_cash_account_name := case p_source when 'cash' then 'Cash on hand' when 'check' then 'Undeposited checks' when 'external_bank_transfer' then 'Bank transfer clearing' else 'Manual payment clearing' end;
  insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
  values (p_organization_id,v_book.id,v_cash_account_code,v_cash_account_name,'asset','debit')
  on conflict (accounting_book_id,account_code) do nothing;
  select a.id into v_cash_account_id from public.ledger_accounts a
  where a.accounting_book_id=v_book.id and a.account_code=v_cash_account_code and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail=v_cash_account_code; end if;
  select a.id into v_ar_account_id from public.ledger_accounts a
  where a.accounting_book_id=v_book.id and a.account_code='1100' and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;

  insert into public.journal_transactions(
    id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,idempotency_key,
    currency_code,correlation_id,created_by,metadata
  ) values (
    v_journal_transaction_id,p_organization_id,v_book.operating_entity_id,v_book.id,'manual_payment',
    (p_received_at at time zone v_property.time_zone)::date,'payment',v_payment_id,'manual-payment:'||p_idempotency_key,
    p_currency_code,v_correlation_id,v_actor_id,jsonb_build_object('source',p_source,'externalReference',v_external_reference,'evidenceDocumentId',p_evidence_document_id)
  );
  insert into public.journal_entries(
    journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
  ) values (
    v_journal_transaction_id,p_organization_id,v_book.id,v_cash_account_id,p_amount_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,'Manual payment received'
  );
  insert into public.journal_entries(
    journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
  ) values (
    v_journal_transaction_id,p_organization_id,v_book.id,v_ar_account_id,p_amount_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,'Resident receivable payment'
  );
  insert into public.payments(
    id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,public_reference,payment_source,
    amount_minor,currency_code,status,reconciliation_status,received_at,journal_transaction_id,manual_reason,manual_evidence_document_id,
    manual_external_reference,receipt_document_id,created_by
  ) values (
    v_payment_id,p_organization_id,v_book.operating_entity_id,v_book.id,v_receivable.id,v_tenancy.id,v_public_reference,p_source,
    p_amount_minor,p_currency_code,'succeeded','unreconciled',p_received_at,v_journal_transaction_id,trim(p_reason),p_evidence_document_id,
    v_external_reference,v_receipt_document_id,v_actor_id
  );
  for v_allocation in
    select a."chargeId" as charge_id,a."amountMinor" as amount_minor
    from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
    order by a."chargeId"
  loop
    insert into public.payment_allocations(organization_id,payment_id,charge_id,amount_minor,allocated_by)
    values (p_organization_id,v_payment_id,v_allocation.charge_id,v_allocation.amount_minor,v_actor_id);
  end loop;
  update public.charges c set status=case
    when totals.allocated_minor=c.amount_minor then 'paid'::public.charge_status
    else 'partially_paid'::public.charge_status end
  from (
    select pa.charge_id,sum(pa.amount_minor) as allocated_minor
    from public.payment_allocations pa where pa.reversed_at is null and pa.charge_id in (
      select a."chargeId" from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
    ) group by pa.charge_id
  ) totals where c.id=totals.charge_id;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,after_data) values
    (p_organization_id,v_actor_id,'user','manual_payment.recorded','payment',v_payment_id,v_correlation_id,trim(p_reason),jsonb_build_object('publicReference',v_public_reference,'source',p_source,'amountMinor',p_amount_minor,'currencyCode',p_currency_code,'reconciliationStatus','unreconciled')),
    (p_organization_id,v_actor_id,'user','payment.allocated','payment',v_payment_id,v_correlation_id,trim(p_reason),jsonb_build_object('allocations',v_canonical_allocations)),
    (p_organization_id,v_actor_id,'user','receipt.generated','document',v_receipt_document_id,v_correlation_id,null,jsonb_build_object('paymentId',v_payment_id,'documentId',v_receipt_document_id));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload) values
    (p_organization_id,'manual_payment.recorded','payment',v_payment_id,v_correlation_id,jsonb_build_object('paymentId',v_payment_id,'publicReference',v_public_reference,'amountMinor',p_amount_minor,'currencyCode',p_currency_code)),
    (p_organization_id,'payment.allocated','payment',v_payment_id,v_correlation_id,jsonb_build_object('paymentId',v_payment_id,'allocations',v_canonical_allocations)),
    (p_organization_id,'receipt.generated','document',v_receipt_document_id,v_correlation_id,jsonb_build_object('paymentId',v_payment_id,'documentId',v_receipt_document_id)),
    (p_organization_id,'reconciliation_exception.created','payment',v_payment_id,v_correlation_id,jsonb_build_object('paymentId',v_payment_id,'reconciliationStatus','unreconciled','source',p_source));

  v_response := jsonb_build_object('paymentId',v_payment_id,'publicReference',v_public_reference,'receiptDocumentId',v_receipt_document_id,'reconciliationStatus','unreconciled');
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='payment',resource_id=v_payment_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='RecordManualPayment' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;

create or replace function public.get_manual_payment_options()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('tenancies',coalesce(jsonb_agg(jsonb_build_object(
    'organizationId',t.organization_id,'tenancyId',t.id,'tenancyStatus',t.status,'propertyName',p.name,'unitCode',u.unit_code,'householdName',h.display_name,
    'currencyCode',l.currency_code,
    'evidenceThresholdMinor',case when coalesce(o.settings->>'manual_payment_evidence_threshold_minor','')~'^[0-9]+$' then (o.settings->>'manual_payment_evidence_threshold_minor')::bigint else 0 end,
    'charges',coalesce((select jsonb_agg(jsonb_build_object(
      'chargeId',c.id,'description',c.description,'dueDate',c.due_date,'amountMinor',c.amount_minor,
      'allocatedMinor',coalesce(a.allocated_minor,0),'remainingMinor',greatest(c.amount_minor-coalesce(a.allocated_minor,0)-private.reserved_rent_minor(t.organization_id,c.id),0)
    ) order by c.due_date,c.created_at) from public.charges c left join lateral (
      select sum(pa.amount_minor) as allocated_minor from public.payment_allocations pa where pa.charge_id=c.id and pa.reversed_at is null
    ) a on true where c.tenancy_id=t.id and c.status in ('open','partially_paid')),'[]'::jsonb),
    'evidenceDocuments',coalesce((select jsonb_agg(jsonb_build_object('documentId',d.id,'title',d.title) order by d.created_at desc)
      from public.documents d where d.organization_id=t.organization_id and d.status='active' and d.source<>'system_generated'
        and (d.property_id is null or d.property_id=t.property_id) and (d.unit_id is null or d.unit_id=t.unit_id)
        and (d.tenancy_id is null or d.tenancy_id=t.id)
        and exists(select 1 from public.document_versions dv where dv.document_id=d.id and dv.organization_id=d.organization_id and dv.upload_status='clean')),'[]'::jsonb)
  ) order by p.name,u.unit_code),'[]'::jsonb))
  from public.tenancies t
  join public.organizations o on o.id=t.organization_id
  join public.properties p on p.id=t.property_id
  join public.units u on u.id=t.unit_id
  join public.households h on h.id=t.household_id
  join public.leases l on l.id=t.lease_id
  join public.receivable_accounts r on r.organization_id=t.organization_id and r.id=t.receivable_account_id
  join public.accounting_books b on b.organization_id=t.organization_id and b.id=r.accounting_book_id
  where t.status in ('active','notice_given','move_out_in_progress','closed')
    and private.has_property_access(t.property_id,'finance.manage')
    and (t.status<>'closed' or (
      r.status='active' and b.status='open' and exists (
        select 1 from public.charges c
        where c.organization_id=t.organization_id and c.tenancy_id=t.id and c.status in ('open','partially_paid')
      )
    ))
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
    left join lateral (select s.next_run_on,s.amount_minor from public.charge_schedules s where s.tenancy_id=t.id and s.status='active' and s.next_run_on is not null order by s.next_run_on limit 1) schedule on true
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
    left join lateral (select s.next_run_on,s.amount_minor from public.charge_schedules s where s.tenancy_id=t.id and s.status='active' and s.next_run_on is not null order by s.next_run_on limit 1) schedule on true
    where t.status in ('scheduled','active','notice_given','move_out_in_progress','closed') and private.can_access_tenancy_finances(t.id,auth.uid())
  ) select jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('tenancyId',tenancy_id,'tenancyStatus',tenancy_status,'propertyName',property_name,'unitCode',unit_code,'currencyCode',currency_code,'balanceMinor',balance_minor,'nextDueDate',next_due_date,'nextDueAmountMinor',next_due_amount_minor,'nextDueStatus',next_due_status) order by property_name,unit_code),'[]'::jsonb)) from scoped
$$;

create or replace function public.prepare_resident_payment_session(
  p_tenancy_id uuid,
  p_amount_minor bigint,
  p_currency_code char(3),
  p_allocation_preference jsonb,
  p_method_preference text,
  p_return_url text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_actor_scope text;
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_unit public.units%rowtype;
  v_organization public.organizations%rowtype;
  v_book public.accounting_books%rowtype;
  v_connection public.provider_connections%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_canonical_allocations jsonb;
  v_allocation_count integer;
  v_allocation_sum bigint;
  v_request_hash text;
  v_resolved_method text;
  v_payment_id uuid := gen_random_uuid();
  v_payment_attempt_id uuid := gen_random_uuid();
  -- Stripe requires Checkout expiry to remain at least 30 minutes in the future;
  -- the extra five minutes absorbs application and network latency.
  v_expires_at timestamptz := now()+interval '35 minutes';
  v_correlation_id uuid := gen_random_uuid();
  v_preparation jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_amount_minor is null or p_amount_minor<=0 or p_amount_minor>9007199254740991 then
    raise exception using errcode='23514',message='INVALID_PAYMENT_AMOUNT';
  end if;
  if p_currency_code not in ('USD','CAD','MXN') then
    raise exception using errcode='23514',message='INVALID_CURRENCY';
  end if;
  if p_method_preference is not null and p_method_preference not in ('bank','card') then
    raise exception using errcode='23514',message='INVALID_PAYMENT_METHOD';
  end if;
  if p_return_url is null or length(p_return_url) not between 10 and 2048 then
    raise exception using errcode='23514',message='INVALID_RETURN_URL';
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if jsonb_typeof(p_allocation_preference)<>'array'
    or jsonb_array_length(p_allocation_preference) not between 1 and 100 then
    raise exception using errcode='23514',message='INVALID_ALLOCATION_PREFERENCE';
  end if;
  if exists(
    select 1 from jsonb_array_elements(p_allocation_preference) a
    where jsonb_typeof(a)<>'object'
      or coalesce(a->>'chargeId','')=''
      or coalesce(a->>'amountMinor','') !~ '^[1-9][0-9]*$'
      or (a->>'amountMinor')::numeric>9007199254740991
      or exists(select 1 from jsonb_object_keys(a) k where k not in ('chargeId','amountMinor'))
  ) then raise exception using errcode='23514',message='INVALID_ALLOCATION_PREFERENCE'; end if;
  begin
    select jsonb_agg(jsonb_build_object('chargeId',x.charge_id,'amountMinor',x.amount_minor) order by x.charge_id),count(*),sum(x.amount_minor)
    into v_canonical_allocations,v_allocation_count,v_allocation_sum
    from (
      select (a->>'chargeId')::uuid as charge_id,(a->>'amountMinor')::bigint as amount_minor
      from jsonb_array_elements(p_allocation_preference) a
    ) x;
  exception when invalid_text_representation then
    raise exception using errcode='22P02',message='INVALID_ALLOCATION_CHARGE_ID';
  end;
  if (select count(distinct (a->>'chargeId')::uuid) from jsonb_array_elements(p_allocation_preference) a)<>v_allocation_count then
    raise exception using errcode='23505',message='DUPLICATE_ALLOCATION_CHARGE';
  end if;
  if v_allocation_sum<>p_amount_minor then
    raise exception using errcode='23514',message='ALLOCATION_TOTAL_MISMATCH';
  end if;

  select t.* into v_tenancy from public.tenancies t
  where t.id=p_tenancy_id and t.status in ('active','notice_given','move_out_in_progress','closed');
  if not found or not private.can_access_tenancy_finances(p_tenancy_id,v_actor_id) then
    raise exception using errcode='42501',message='TENANCY_SCOPE_DENIED';
  end if;
  select p.* into strict v_property from public.properties p where p.id=v_tenancy.property_id;
  select u.* into strict v_unit from public.units u where u.id=v_tenancy.unit_id;
  select o.* into strict v_organization from public.organizations o where o.id=v_tenancy.organization_id and o.status in ('trial','active');
  select b.* into strict v_book
  from public.receivable_accounts r join public.accounting_books b
    on b.organization_id=r.organization_id and b.id=r.accounting_book_id
  where r.organization_id=v_tenancy.organization_id and r.id=v_tenancy.receivable_account_id
    and r.status='active' and b.status='open';
  if v_book.functional_currency_code<>p_currency_code then
    raise exception using errcode='23514',message='CURRENCY_MISMATCH';
  end if;

  select c.* into v_connection from public.provider_connections c
  where c.organization_id=v_tenancy.organization_id
    and c.operating_entity_id=v_book.operating_entity_id
    and c.provider_code='stripe'
    and c.status='enabled'
    and c.charges_enabled;
  if not found then raise exception using errcode='23514',message='PAYMENT_CONNECTION_UNAVAILABLE'; end if;

  if p_method_preference='card' then
    if coalesce(v_connection.capabilities->>'card_payments','')<>'active' then
      raise exception using errcode='23514',message='PAYMENT_METHOD_UNAVAILABLE';
    end if;
    v_resolved_method := 'card';
  elsif p_method_preference='bank' then
    v_resolved_method := case
      when v_property.country_code='US' and coalesce(v_connection.capabilities->>'us_bank_account_ach_payments','')='active' then 'us_bank_account'
      when v_property.country_code='CA' and coalesce(v_connection.capabilities->>'acss_debit_payments','')='active' then 'acss_debit'
      else null end;
    if v_resolved_method is null then raise exception using errcode='23514',message='PAYMENT_METHOD_UNAVAILABLE'; end if;
  else
    v_resolved_method := case
      when coalesce(v_connection.capabilities->>'card_payments','')='active' then 'card'
      when v_property.country_code='US' and coalesce(v_connection.capabilities->>'us_bank_account_ach_payments','')='active' then 'us_bank_account'
      when v_property.country_code='CA' and coalesce(v_connection.capabilities->>'acss_debit_payments','')='active' then 'acss_debit'
      else null end;
    if v_resolved_method is null then raise exception using errcode='23514',message='PAYMENT_METHOD_UNAVAILABLE'; end if;
  end if;

  v_actor_scope := 'user:'||v_actor_id::text;
  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'tenancyId',p_tenancy_id,'amountMinor',p_amount_minor,'currencyCode',p_currency_code,
    'allocationPreference',v_canonical_allocations,'methodPreference',p_method_preference,'returnUrl',p_return_url
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',v_tenancy.organization_id,v_actor_scope,'CreateResidentPaymentSession',trim(p_idempotency_key)
  ),0));
  select r.* into v_previous from private.idempotency_records r
  where r.organization_id=v_tenancy.organization_id and r.actor_scope=v_actor_scope
    and r.route='CreateResidentPaymentSession' and r.idempotency_key=trim(p_idempotency_key);
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return jsonb_build_object('replayResponse',v_previous.response_body); end if;
    if v_previous.state='processing' and (v_previous.response_body->>'expiresAt')::timestamptz>now() then
      return v_previous.response_body;
    end if;
    raise exception using errcode='40001',message='SESSION_PREPARATION_EXPIRED';
  end if;

  perform c.id from public.charges c
  join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
  order by c.id for update;
  if (
    select count(*) from public.charges c
    join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
    where c.organization_id=v_tenancy.organization_id
      and c.tenancy_id=v_tenancy.id
      and c.accounting_book_id=v_book.id
      and c.receivable_account_id=v_tenancy.receivable_account_id
      and c.currency_code=p_currency_code
      and c.status in ('open','partially_paid')
      and lower(c.charge_type) not in ('security_deposit','deposit')
  )<>v_allocation_count then raise exception using errcode='23514',message='CHARGE_NOT_AVAILABLE'; end if;
  if exists(
    select 1
    from jsonb_to_recordset(v_canonical_allocations) requested("chargeId" uuid,"amountMinor" bigint)
    join public.charges c on c.id=requested."chargeId"
    left join lateral (
      select coalesce(sum(pa.amount_minor),0) as allocated_minor
      from public.payment_allocations pa where pa.charge_id=c.id and pa.reversed_at is null
    ) allocated on true
    where requested."amountMinor">c.amount_minor-allocated.allocated_minor-private.reserved_rent_minor(v_tenancy.organization_id,c.id)
  ) then raise exception using errcode='23514',message='ALLOCATION_EXCEEDS_AVAILABLE'; end if;

  insert into public.payments(
    id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,
    public_reference,payment_source,amount_minor,currency_code,status,created_by
  ) values (
    v_payment_id,v_tenancy.organization_id,v_book.operating_entity_id,v_book.id,v_tenancy.receivable_account_id,v_tenancy.id,
    'PAY-'||upper(substr(replace(v_payment_id::text,'-',''),1,12)),'provider',p_amount_minor,p_currency_code,'created',v_actor_id
  );
  insert into public.payment_attempts(
    id,organization_id,payment_id,provider_connection_id,method_code,provider_event_account_id,
    provider_status,allocation_preference,idempotency_key,expires_at
  ) values (
    v_payment_attempt_id,v_tenancy.organization_id,v_payment_id,v_connection.id,v_resolved_method,v_connection.provider_account_id,
    'creating',v_canonical_allocations,trim(p_idempotency_key),v_expires_at
  );

  v_preparation := jsonb_build_object(
    'paymentId',v_payment_id,'paymentAttemptId',v_payment_attempt_id,
    'organizationId',v_tenancy.organization_id,'tenancyId',v_tenancy.id,
    'propertyName',v_property.name,'unitCode',v_unit.unit_code,'organizationName',v_organization.display_name,
    'amountMinor',p_amount_minor,'currencyCode',p_currency_code,'allocationPreference',v_canonical_allocations,
    'methodPreference',p_method_preference,'providerMethodCode',v_resolved_method,
    'providerConnectionId',v_connection.id,'providerAccountId',v_connection.provider_account_id,
    'returnUrl',p_return_url,'expiresAt',v_expires_at,'replayResponse',null
  );
  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,response_body,resource_type,resource_id,expires_at
  ) values (
    v_tenancy.organization_id,v_actor_id,v_actor_scope,'CreateResidentPaymentSession',trim(p_idempotency_key),v_request_hash,
    v_preparation,'payment',v_payment_id,now()+interval '24 hours'
  );
  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data
  ) values (
    v_tenancy.organization_id,v_actor_id,'user','payment.created','payment',v_payment_id,v_correlation_id,
    jsonb_build_object('tenancyId',v_tenancy.id,'amountMinor',p_amount_minor,'currencyCode',p_currency_code,'status','created')
  );
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (
    v_tenancy.organization_id,'payment.created','payment',v_payment_id,v_correlation_id,
    jsonb_build_object('paymentId',v_payment_id,'tenancyId',v_tenancy.id,'amountMinor',p_amount_minor,'currencyCode',p_currency_code,'status','created')
  );
  return v_preparation;
end;
$$;

create or replace function public.complete_resident_payment_session(
  p_actor_user_id uuid,
  p_organization_id uuid,
  p_payment_id uuid,
  p_payment_attempt_id uuid,
  p_tenancy_id uuid,
  p_amount_minor bigint,
  p_currency_code char(3),
  p_allocation_preference jsonb,
  p_method_preference text,
  p_return_url text,
  p_provider_connection_id uuid,
  p_provider_account_id text,
  p_provider_checkout_session_id text,
  p_provider_payment_intent_id text,
  p_provider_status text,
  p_checkout_url text,
  p_provider_expires_at timestamptz,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_scope text := 'user:'||p_actor_user_id::text;
  v_previous private.idempotency_records%rowtype;
  v_payment public.payments%rowtype;
  v_attempt public.payment_attempts%rowtype;
  v_connection public.provider_connections%rowtype;
  v_canonical_allocations jsonb;
  v_request_hash text;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if p_actor_user_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_provider_checkout_session_id is null or p_provider_checkout_session_id !~ '^cs_(test_|live_)?[A-Za-z0-9]+$'
    or (p_provider_payment_intent_id is not null and p_provider_payment_intent_id !~ '^pi_[A-Za-z0-9]+$')
    or p_provider_account_id !~ '^acct_[A-Za-z0-9]+$'
    or p_checkout_url is null or p_checkout_url !~ '^https://checkout\.stripe\.com/'
    or p_provider_expires_at is null or p_provider_expires_at<=now()
    or length(p_provider_status) not between 1 and 80 then
    raise exception using errcode='23514',message='INVALID_PROVIDER_SESSION';
  end if;
  select jsonb_agg(jsonb_build_object('chargeId',x.charge_id,'amountMinor',x.amount_minor) order by x.charge_id)
  into v_canonical_allocations
  from (
    select (a->>'chargeId')::uuid as charge_id,(a->>'amountMinor')::bigint as amount_minor
    from jsonb_array_elements(p_allocation_preference) a
  ) x;
  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'tenancyId',p_tenancy_id,'amountMinor',p_amount_minor,'currencyCode',p_currency_code,
    'allocationPreference',v_canonical_allocations,'methodPreference',p_method_preference,'returnUrl',p_return_url
  )::text,'UTF8')),'hex');

  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',p_organization_id,v_actor_scope,'CreateResidentPaymentSession',trim(p_idempotency_key)
  ),0));
  select r.* into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_scope=v_actor_scope
    and r.route='CreateResidentPaymentSession' and r.idempotency_key=trim(p_idempotency_key)
  for update;
  if not found then raise exception using errcode='P0002',message='PAYMENT_PREPARATION_NOT_FOUND'; end if;
  if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
  if not private.can_access_tenancy_finances(p_tenancy_id,p_actor_user_id) then
    raise exception using errcode='42501',message='TENANCY_SCOPE_DENIED';
  end if;
  if v_previous.state='completed' then return v_previous.response_body; end if;
  if v_previous.state<>'processing' then raise exception using errcode='40001',message='PAYMENT_PREPARATION_UNAVAILABLE'; end if;
  if (v_previous.response_body->>'expiresAt')::timestamptz<=now() then
    raise exception using errcode='40001',message='SESSION_PREPARATION_EXPIRED';
  end if;
  if v_previous.resource_id<>p_payment_id
    or v_previous.response_body->>'paymentAttemptId'<>p_payment_attempt_id::text
    or v_previous.response_body->>'providerConnectionId'<>p_provider_connection_id::text
    or v_previous.response_body->>'providerAccountId'<>p_provider_account_id then
    raise exception using errcode='23505',message='PROVIDER_SESSION_MISMATCH';
  end if;

  select p.* into v_payment from public.payments p
  where p.id=p_payment_id and p.organization_id=p_organization_id and p.tenancy_id=p_tenancy_id
    and p.status='created' for update;
  if not found then raise exception using errcode='40001',message='PAYMENT_STATE_CONFLICT'; end if;
  select a.* into v_attempt from public.payment_attempts a
  where a.id=p_payment_attempt_id and a.organization_id=p_organization_id and a.payment_id=p_payment_id
    and a.provider_status='creating' for update;
  if not found then raise exception using errcode='40001',message='PAYMENT_ATTEMPT_STATE_CONFLICT'; end if;
  select c.* into v_connection from public.provider_connections c
  where c.id=p_provider_connection_id and c.organization_id=p_organization_id
    and c.provider_account_id=p_provider_account_id and c.provider_code='stripe'
    and c.status='enabled' and c.charges_enabled;
  if not found then raise exception using errcode='23514',message='PAYMENT_CONNECTION_UNAVAILABLE'; end if;

  update public.payment_attempts a set
    provider_checkout_session_id=p_provider_checkout_session_id,
    provider_payment_intent_id=p_provider_payment_intent_id,
    provider_status=p_provider_status,
    expires_at=p_provider_expires_at
  where a.id=v_attempt.id;
  update public.payments p set status='pending' where p.id=v_payment.id;

  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data
  ) values (
    p_organization_id,p_actor_user_id,'user','payment_attempt.initiated','payment_attempt',p_payment_attempt_id,v_correlation_id,
    jsonb_build_object('paymentId',p_payment_id,'methodCode',v_attempt.method_code,'providerStatus',p_provider_status,'expiresAt',p_provider_expires_at)
  );
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (
    p_organization_id,'payment_attempt.initiated','payment_attempt',p_payment_attempt_id,v_correlation_id,
    jsonb_build_object('paymentAttemptId',p_payment_attempt_id,'paymentId',p_payment_id,'methodCode',v_attempt.method_code,'providerStatus',p_provider_status,'expiresAt',p_provider_expires_at)
  );

  v_response := jsonb_build_object(
    'paymentId',p_payment_id,'paymentAttemptId',p_payment_attempt_id,
    'providerAccountId',p_provider_account_id,'checkoutUrl',p_checkout_url,'status','pending'
  );
  update private.idempotency_records r set
    state='completed',response_status=201,response_body=v_response,completed_at=now()
  where r.id=v_previous.id;
  return v_response;
end;
$$;

create or replace function public.get_resident_payment_session_options()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with scoped as (
    select
      t.id as tenancy_id,t.status as tenancy_status,t.organization_id,o.display_name as organization_name,
      p.name as property_name,u.unit_code,b.functional_currency_code as currency_code,
      coalesce(pc.status,'not_connected') as connection_status,
      (
        case when coalesce(pc.capabilities->>'card_payments','')='active' and pc.status='enabled' and pc.charges_enabled
          then '["card"]'::jsonb else '[]'::jsonb end
        || case when pc.status='enabled' and pc.charges_enabled and (
          (p.country_code='US' and coalesce(pc.capabilities->>'us_bank_account_ach_payments','')='active')
          or (p.country_code='CA' and coalesce(pc.capabilities->>'acss_debit_payments','')='active')
        ) then '["bank"]'::jsonb else '[]'::jsonb end
      ) as available_methods,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'chargeId',c.id,'description',c.description,'dueDate',c.due_date,
          'amountMinor',c.amount_minor,'remainingMinor',available.remaining_minor
        ) order by c.due_date,c.created_at)
        from public.charges c
        cross join lateral (
          select c.amount_minor
            -coalesce((select sum(pa.amount_minor) from public.payment_allocations pa where pa.charge_id=c.id and pa.reversed_at is null),0)
            -private.reserved_rent_minor(t.organization_id,c.id) as remaining_minor
        ) available
        where c.tenancy_id=t.id and c.status in ('open','partially_paid')
          and lower(c.charge_type) not in ('security_deposit','deposit') and available.remaining_minor>0
      ),'[]'::jsonb) as charges
    from public.tenancies t
    join public.organizations o on o.id=t.organization_id
    join public.properties p on p.id=t.property_id
    join public.units u on u.id=t.unit_id
    join public.receivable_accounts r on r.organization_id=t.organization_id and r.id=t.receivable_account_id and r.status='active'
    join public.accounting_books b on b.organization_id=r.organization_id and b.id=r.accounting_book_id and b.status='open'
    left join public.provider_connections pc on pc.organization_id=t.organization_id
      and pc.operating_entity_id=b.operating_entity_id and pc.provider_code='stripe'
    where t.status in ('active','notice_given','move_out_in_progress','closed')
      and (select private.can_access_tenancy_finances(t.id,auth.uid()))
  )
  select jsonb_build_object('tenancies',coalesce(jsonb_agg(jsonb_build_object(
    'tenancyId',tenancy_id,'tenancyStatus',tenancy_status,'organizationId',organization_id,'organizationName',organization_name,
    'propertyName',property_name,'unitCode',unit_code,'currencyCode',currency_code,
    'connectionStatus',connection_status,'availableMethods',available_methods,'charges',charges
  ) order by property_name,unit_code) filter (where jsonb_array_length(charges)>0),'[]'::jsonb))
  from scoped;
$$;

create or replace function public.get_resident_payment_history()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object(
    'paymentId',pay.id,'publicReference',pay.public_reference,'propertyName',p.name,'unitCode',u.unit_code,
    'source',pay.payment_source,'amountMinor',pay.amount_minor,'currencyCode',pay.currency_code,'status',pay.status,
    'reconciliationStatus',pay.reconciliation_status,'receivedAt',pay.received_at,
    'receiptDocumentId',pay.receipt_document_id
  ) order by coalesce(pay.received_at,pay.created_at) desc),'[]'::jsonb))
  from public.payments pay
  join public.tenancies t on t.id=pay.tenancy_id
  join public.properties p on p.id=t.property_id
  join public.units u on u.id=t.unit_id
  where pay.status<>'created' and private.can_access_tenancy_finances(t.id,auth.uid())
$$;

create or replace function public.get_payment_receipt(p_document_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  select jsonb_build_object(
    'documentId',pay.receipt_document_id,'paymentId',pay.id,'publicReference',pay.public_reference,
    'organizationName',o.display_name,'propertyName',p.name,'unitCode',u.unit_code,'householdName',h.display_name,
    'source',pay.payment_source,'amountMinor',pay.amount_minor,'currencyCode',pay.currency_code,'status',pay.status,
    'reconciliationStatus',pay.reconciliation_status,'receivedAt',pay.received_at,'reason',pay.manual_reason,
    'externalReference',pay.manual_external_reference,'generatedAt',d.created_at,
    'allocations',coalesce((select jsonb_agg(jsonb_build_object(
      'chargeId',c.id,'description',c.description,'dueDate',c.due_date,'amountMinor',pa.amount_minor
    ) order by c.due_date,c.created_at) from public.payment_allocations pa join public.charges c on c.id=pa.charge_id
      where pa.payment_id=pay.id and pa.reversed_at is null),'[]'::jsonb)
  ) into v_result
  from public.payments pay join public.documents d on d.id=pay.receipt_document_id
  join public.organizations o on o.id=pay.organization_id join public.tenancies t on t.id=pay.tenancy_id
  join public.properties p on p.id=t.property_id join public.units u on u.id=t.unit_id join public.households h on h.id=t.household_id
  where pay.receipt_document_id=p_document_id
    and (private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage') or private.can_access_tenancy_finances(t.id,auth.uid()));
  if v_result is null then raise exception using errcode='P0002',message='RECEIPT_NOT_FOUND'; end if;
  return v_result;
end;
$$;

create or replace function public.get_resident_payment_retry_context(p_payment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  select jsonb_build_object(
    'paymentId',pay.id,
    'publicReference',pay.public_reference,
    'tenancyId',pay.tenancy_id,
    'amountMinor',pay.amount_minor,
    'currencyCode',pay.currency_code,
    'method',case
      when attempt.method_code='card' then 'card'
      when attempt.method_code in ('us_bank_account','acss_debit') then 'bank'
      else 'card'
    end,
    'allocations',attempt.allocation_preference,
    'failureCode',coalesce(attempt.failure_code,'payment_failed'),
    'failedAt',coalesce(attempt.failed_at,attempt.expires_at,attempt.confirmed_at,attempt.initiated_at)
  ) into v_result
  from public.payments pay
  join lateral (
    select candidate.*
    from public.payment_attempts candidate
    where candidate.payment_id=pay.id
    order by candidate.initiated_at desc,candidate.id desc
    limit 1
  ) attempt on true
  where pay.id=p_payment_id
    and pay.payment_source='provider'
    and pay.status='failed'
    and attempt.provider_status in ('expired','failed','canceled','cancelled')
    and private.can_access_tenancy_finances(pay.tenancy_id,auth.uid());

  if v_result is null then
    raise exception using errcode='P0002',message='PAYMENT_NOT_RETRYABLE';
  end if;
  return v_result;
end;
$$;
create or replace function public.write_off_receivable(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_charge_ids uuid[],
  p_reason text,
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
  v_reason text := nullif(trim(coalesce(p_reason,'')),'');
  v_charge_ids uuid[];
  v_charge_count integer;
  v_total_minor bigint;
  v_expense_account_id uuid;
  v_ar_account_id uuid;
  v_journal_transaction_id uuid := gen_random_uuid();
  v_charge record;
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
    raise exception using errcode='23514',message='INVALID_WRITE_OFF_REASON';
  end if;
  select array_agg(distinct id order by id) into v_charge_ids from unnest(coalesce(p_charge_ids,array[]::uuid[])) id;
  if v_charge_ids is null or array_length(v_charge_ids,1) not between 1 and 100 then
    raise exception using errcode='23514',message='INVALID_WRITE_OFF_CHARGES';
  end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  select p.* into v_property from public.properties p where p.id=v_tenancy.property_id and p.organization_id=p_organization_id;
  select r.* into v_receivable from public.receivable_accounts r
  where r.id=v_tenancy.receivable_account_id and r.organization_id=p_organization_id and r.status='active';
  if not found then raise exception using errcode='23514',message='RECEIVABLE_ACCOUNT_NOT_ACTIVE'; end if;
  select b.* into v_book from public.accounting_books b where b.id=v_receivable.accounting_book_id and b.organization_id=p_organization_id and b.status='open';
  if not found then raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN'; end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'tenancyId',p_tenancy_id,'chargeIds',to_jsonb(v_charge_ids),'reason',v_reason
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='WriteOffReceivable' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  -- Lock the charges, then confirm every requested charge is a writable receivable on this tenancy
  -- and sum the outstanding. Runs AFTER the idempotency short-circuit: a successful replay finds the
  -- charges already 'written_off' and must return the stored response instead of failing this guard.
  perform 1 from public.charges c where c.id=any(v_charge_ids) and c.organization_id=p_organization_id order by c.id for update;
  select count(*),coalesce(sum(c.amount_minor-coalesce(al.allocated_minor,0)),0)
    into v_charge_count,v_total_minor
  from public.charges c
  left join lateral (
    select coalesce(sum(pa.amount_minor),0) as allocated_minor from public.payment_allocations pa
    where pa.charge_id=c.id and pa.reversed_at is null
  ) al on true
  where c.id=any(v_charge_ids) and c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id
    and c.accounting_book_id=v_book.id and c.receivable_account_id=v_receivable.id
    and c.currency_code=v_receivable.currency_code and c.status in ('open','partially_paid');
  if v_charge_count<>array_length(v_charge_ids,1) then
    raise exception using errcode='23514',message='WRITE_OFF_CHARGE_NOT_AVAILABLE';
  end if;
  if v_total_minor<=0 then raise exception using errcode='22003',message='WRITE_OFF_AMOUNT_INVALID'; end if;
  if exists (
    select 1 from unnest(v_charge_ids) selected(id)
    where private.reserved_rent_minor(p_organization_id,selected.id)>0
  ) then raise exception using errcode='23514',message='PAYMENT_RESERVATION_CONFLICT'; end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'WriteOffReceivable',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
  values (p_organization_id,v_book.id,'6300','Bad debt expense','expense','debit')
  on conflict (accounting_book_id,account_code) do nothing;
  select a.id into v_expense_account_id from public.ledger_accounts a
  where a.accounting_book_id=v_book.id and a.account_code='6300' and a.account_class='expense' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='6300'; end if;
  select a.id into v_ar_account_id from public.ledger_accounts a
  where a.accounting_book_id=v_book.id and a.account_code='1100' and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;

  insert into public.journal_transactions(
    id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,idempotency_key,
    currency_code,correlation_id,created_by,metadata
  ) values (
    v_journal_transaction_id,p_organization_id,v_book.operating_entity_id,v_book.id,'receivable_write_off',
    (now() at time zone v_property.time_zone)::date,'receivable_account',v_receivable.id,'receivable-write-off:'||p_idempotency_key,
    v_receivable.currency_code,v_correlation_id,v_actor_id,
    jsonb_build_object('tenancyId',v_tenancy.id,'chargeIds',to_jsonb(v_charge_ids),'reason',v_reason)
  );
  for v_charge in
    select c.id,c.description,(c.amount_minor-coalesce(al.allocated_minor,0)) as remaining_minor
    from public.charges c
    left join lateral (
      select coalesce(sum(pa.amount_minor),0) as allocated_minor from public.payment_allocations pa
      where pa.charge_id=c.id and pa.reversed_at is null
    ) al on true
    where c.id=any(v_charge_ids) and c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id
      and c.status in ('open','partially_paid')
    order by c.id
  loop
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_journal_transaction_id,p_organization_id,v_book.id,v_expense_account_id,v_charge.remaining_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,
      'Write-off: '||v_charge.description
    );
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_journal_transaction_id,p_organization_id,v_book.id,v_ar_account_id,v_charge.remaining_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,
      'Receivable written off'
    );
    update public.charges set status='written_off',voided_by_transaction_id=v_journal_transaction_id where id=v_charge.id;
  end loop;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,after_data)
  values (p_organization_id,v_actor_id,'user','receivable.written_off','receivable_account',v_receivable.id,v_correlation_id,v_reason,
    jsonb_build_object('tenancyId',v_tenancy.id,'journalTransactionId',v_journal_transaction_id,'writtenOffMinor',v_total_minor,
      'currencyCode',v_receivable.currency_code,'chargeIds',to_jsonb(v_charge_ids)));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'receivable.written_off','receivable_account',v_receivable.id,v_correlation_id,
    jsonb_build_object('tenancyId',v_tenancy.id,'journalTransactionId',v_journal_transaction_id,'writtenOffMinor',v_total_minor,
      'currencyCode',v_receivable.currency_code,'chargeIds',to_jsonb(v_charge_ids)));

  v_response := jsonb_build_object(
    'receivableAccountId',v_receivable.id,'tenancyId',v_tenancy.id,'journalTransactionId',v_journal_transaction_id,
    'writtenOffMinor',v_total_minor,'currencyCode',v_receivable.currency_code,'chargeCount',v_charge_count,'chargeIds',to_jsonb(v_charge_ids)
  );
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='journal_transaction',resource_id=v_journal_transaction_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='WriteOffReceivable' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
create or replace function public.reverse_or_correct_payment(
  p_payment_id uuid,
  p_correction_type text,
  p_reason text,
  p_expected_status text,
  p_expected_version integer,
  p_replacement_allocations jsonb,
  p_metadata_correction jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_actor_scope text;
  v_payment public.payments%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_request_hash text;
  v_canonical_allocations jsonb;
  v_allocation_count integer;
  v_allocation_sum bigint;
  v_before_allocations jsonb;
  v_after_allocations jsonb;
  v_affected_charge_ids uuid[];
  v_ar_account_id uuid;
  v_cash_account_id uuid;
  v_corrective_journal_id uuid;
  v_correlation_id uuid := gen_random_uuid();
  v_new_status public.payment_status;
  v_new_version integer;
  v_corrected_at timestamptz := now();
  v_response jsonb;
  v_allocation record;
  v_new_manual_reason text;
  v_new_external_reference text;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_correction_type not in ('return','reversal','allocation_correction','metadata_correction') then
    raise exception using errcode='23514',message='INVALID_CORRECTION_TYPE';
  end if;
  if length(trim(coalesce(p_reason,''))) not between 3 and 1000 then
    raise exception using errcode='23514',message='CORRECTION_REASON_REQUIRED';
  end if;
  if p_expected_version is null or p_expected_version<1 then
    raise exception using errcode='23514',message='EXPECTED_VERSION_REQUIRED';
  end if;
  if p_expected_status is null or length(trim(p_expected_status)) not between 1 and 40 then
    raise exception using errcode='23514',message='EXPECTED_STATUS_REQUIRED';
  end if;

  select p.* into v_payment from public.payments p where p.id=p_payment_id;
  if not found then raise exception using errcode='P0002',message='PAYMENT_NOT_FOUND'; end if;
  select t.* into v_tenancy from public.tenancies t
  where t.id=v_payment.tenancy_id and t.organization_id=v_payment.organization_id;
  select p.* into v_property from public.properties p
  where p.id=v_tenancy.property_id and p.organization_id=v_payment.organization_id;
  if not private.has_property_access(v_property.id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  if v_payment.payment_source='provider' then
    raise exception using errcode='23514',message='PROVIDER_PAYMENT_REQUIRES_REFUND_WORKFLOW';
  end if;

  if p_correction_type='allocation_correction' then
    if jsonb_typeof(p_replacement_allocations)<>'array'
      or jsonb_array_length(p_replacement_allocations) not between 1 and 100 then
      raise exception using errcode='23514',message='INVALID_REPLACEMENT_ALLOCATIONS';
    end if;
    if exists(
      select 1 from jsonb_array_elements(p_replacement_allocations) a
      where jsonb_typeof(a)<>'object' or coalesce(a->>'chargeId','')=''
        or coalesce(a->>'amountMinor','') !~ '^[1-9][0-9]*$'
        or (a->>'amountMinor')::numeric>9007199254740991
    ) then raise exception using errcode='23514',message='INVALID_REPLACEMENT_ALLOCATIONS'; end if;
    begin
      select jsonb_agg(jsonb_build_object('chargeId',x.charge_id,'amountMinor',x.amount_minor) order by x.charge_id),count(*),sum(x.amount_minor)
      into v_canonical_allocations,v_allocation_count,v_allocation_sum
      from (
        select (a->>'chargeId')::uuid as charge_id,(a->>'amountMinor')::bigint as amount_minor
        from jsonb_array_elements(p_replacement_allocations) a
      ) x;
    exception when invalid_text_representation then
      raise exception using errcode='22P02',message='INVALID_ALLOCATION_CHARGE_ID';
    end;
    if (select count(distinct (a->>'chargeId')::uuid) from jsonb_array_elements(p_replacement_allocations) a)<>v_allocation_count then
      raise exception using errcode='23505',message='DUPLICATE_ALLOCATION_CHARGE';
    end if;
    if v_allocation_sum<>v_payment.amount_minor then
      raise exception using errcode='23514',message='ALLOCATION_TOTAL_MISMATCH';
    end if;
  elsif p_replacement_allocations is not null then
    raise exception using errcode='23514',message='REPLACEMENT_ALLOCATIONS_NOT_ALLOWED';
  end if;

  if p_correction_type='metadata_correction' then
    if jsonb_typeof(p_metadata_correction)<>'object'
      or not (p_metadata_correction ? 'manualReason' or p_metadata_correction ? 'externalReference')
      or exists(select 1 from jsonb_object_keys(p_metadata_correction) k where k not in ('manualReason','externalReference')) then
      raise exception using errcode='23514',message='INVALID_METADATA_CORRECTION';
    end if;
    v_new_manual_reason := case when p_metadata_correction ? 'manualReason' then nullif(trim(p_metadata_correction->>'manualReason'),'') else v_payment.manual_reason end;
    v_new_external_reference := case when p_metadata_correction ? 'externalReference' then nullif(trim(p_metadata_correction->>'externalReference'),'') else v_payment.manual_external_reference end;
    if v_new_manual_reason is null or length(v_new_manual_reason) not between 3 and 1000
      or (v_new_external_reference is not null and length(v_new_external_reference)>160) then
      raise exception using errcode='23514',message='INVALID_METADATA_CORRECTION';
    end if;
    if v_new_external_reference is not null and exists(
      select 1 from public.payments p where p.organization_id=v_payment.organization_id and p.id<>v_payment.id
        and p.payment_source=v_payment.payment_source and lower(p.manual_external_reference)=lower(v_new_external_reference)
    ) then raise exception using errcode='23505',message='DUPLICATE_EXTERNAL_REFERENCE'; end if;
  elsif p_metadata_correction is not null then
    raise exception using errcode='23514',message='METADATA_CORRECTION_NOT_ALLOWED';
  end if;

  v_actor_scope := 'user:'||v_actor_id::text;
  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'paymentId',p_payment_id,'correctionType',p_correction_type,'reason',trim(p_reason),
    'expectedStatus',p_expected_status,'expectedVersion',p_expected_version,
    'replacementAllocations',v_canonical_allocations,'metadataCorrection',p_metadata_correction
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',v_payment.organization_id,v_actor_scope,'ReverseOrCorrectPayment',trim(p_idempotency_key)),0));
  select * into v_previous from private.idempotency_records r
  where r.organization_id=v_payment.organization_id and r.actor_scope=v_actor_scope
    and r.route='ReverseOrCorrectPayment' and r.idempotency_key=trim(p_idempotency_key);
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select p.* into v_payment from public.payments p where p.id=p_payment_id for update;
  if v_payment.status::text<>p_expected_status then raise exception using errcode='40001',message='PAYMENT_STATUS_CONFLICT'; end if;
  if v_payment.version<>p_expected_version then raise exception using errcode='40001',message='PAYMENT_VERSION_CONFLICT'; end if;
  if v_payment.status<>'succeeded' then
    raise exception using errcode='23514',message='PAYMENT_NOT_CORRECTABLE';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationId',pa.id,'chargeId',pa.charge_id,'amountMinor',pa.amount_minor
  ) order by pa.charge_id,pa.allocated_at),'[]'::jsonb)
  into v_before_allocations from public.payment_allocations pa
  where pa.payment_id=v_payment.id and pa.reversed_at is null;

  if p_correction_type='allocation_correction' then
    perform c.id from public.charges c
    join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
    order by c.id for update;
    if (
      select count(*) from public.charges c
      join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
      where c.organization_id=v_payment.organization_id and c.tenancy_id=v_payment.tenancy_id
        and c.accounting_book_id=v_payment.accounting_book_id and c.receivable_account_id=v_payment.receivable_account_id
        and c.currency_code=v_payment.currency_code and c.status in ('open','partially_paid','paid')
    )<>v_allocation_count then raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE'; end if;
    if exists(
      select 1 from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
      join public.charges c on c.id=a."chargeId"
      left join lateral (
        select coalesce(sum(pa.amount_minor),0) as allocated_minor
        from public.payment_allocations pa
        where pa.charge_id=c.id and pa.payment_id<>v_payment.id and pa.reversed_at is null
      ) totals on true
      where a."amountMinor">c.amount_minor-totals.allocated_minor-private.reserved_rent_minor(v_payment.organization_id,c.id)
    ) then raise exception using errcode='23514',message='CHARGE_OVERALLOCATED'; end if;
  end if;

  select coalesce(array_agg(distinct charge_id),'{}'::uuid[]) into v_affected_charge_ids
  from (
    select pa.charge_id from public.payment_allocations pa where pa.payment_id=v_payment.id and pa.reversed_at is null
    union all
    select a."chargeId" from jsonb_to_recordset(coalesce(v_canonical_allocations,'[]'::jsonb)) a("chargeId" uuid,"amountMinor" bigint)
  ) affected;

  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at)
  values (v_payment.organization_id,v_actor_id,v_actor_scope,'ReverseOrCorrectPayment',trim(p_idempotency_key),v_request_hash,now()+interval '24 hours');

  if p_correction_type in ('return','reversal','allocation_correction') then
    update public.payment_allocations pa
    set reversed_at=v_corrected_at,reversal_reason=trim(p_reason)
    where pa.payment_id=v_payment.id and pa.reversed_at is null;
  end if;
  if p_correction_type='allocation_correction' then
    for v_allocation in
      select a."chargeId" as charge_id,a."amountMinor" as amount_minor
      from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
      order by a."chargeId"
    loop
      insert into public.payment_allocations(organization_id,payment_id,charge_id,amount_minor,allocated_by)
      values (v_payment.organization_id,v_payment.id,v_allocation.charge_id,v_allocation.amount_minor,v_actor_id);
    end loop;
  end if;

  if p_correction_type in ('return','reversal','allocation_correction') then
    update public.charges c set status=case
      when totals.allocated_minor=0 then 'open'::public.charge_status
      when totals.allocated_minor=c.amount_minor then 'paid'::public.charge_status
      else 'partially_paid'::public.charge_status end
    from (
      select affected.charge_id,coalesce(sum(pa.amount_minor) filter (where pa.reversed_at is null),0) as allocated_minor
      from unnest(v_affected_charge_ids) affected(charge_id)
      left join public.payment_allocations pa on pa.charge_id=affected.charge_id
      group by affected.charge_id
    ) totals
    where c.id=totals.charge_id and c.status in ('open','partially_paid','paid');
  end if;

  if p_correction_type in ('return','reversal','allocation_correction') then
    select a.id into v_ar_account_id from public.ledger_accounts a
    where a.accounting_book_id=v_payment.accounting_book_id and a.account_code='1100'
      and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
    if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;
    if p_correction_type in ('return','reversal') then
      select e.ledger_account_id into v_cash_account_id
      from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.journal_transaction_id=v_payment.journal_transaction_id and e.debit_minor>0 and a.account_code<>'1100'
      order by e.id limit 1;
      if not found then raise exception using errcode='23514',message='ORIGINAL_PAYMENT_JOURNAL_INVALID'; end if;
    else
      v_cash_account_id := v_ar_account_id;
    end if;
    v_corrective_journal_id := gen_random_uuid();
    insert into public.journal_transactions(
      id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,
      idempotency_key,currency_code,correlation_id,reversal_of_transaction_id,created_by,metadata
    ) values (
      v_corrective_journal_id,v_payment.organization_id,v_payment.operating_entity_id,v_payment.accounting_book_id,
      p_correction_type,(v_corrected_at at time zone v_property.time_zone)::date,'payment_correction',v_payment.id,
      'payment-correction:'||trim(p_idempotency_key),v_payment.currency_code,v_correlation_id,
      case when p_correction_type in ('return','reversal') then v_payment.journal_transaction_id else null end,
      v_actor_id,jsonb_build_object('correctionType',p_correction_type,'reason',trim(p_reason),'beforeAllocations',v_before_allocations,'replacementAllocations',v_canonical_allocations)
    );
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,
      property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_corrective_journal_id,v_payment.organization_id,v_payment.accounting_book_id,v_ar_account_id,v_payment.amount_minor,
      v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,
      case when p_correction_type='allocation_correction' then 'Allocation correction control entry' else 'Resident receivable reopened' end
    );
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,
      property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_corrective_journal_id,v_payment.organization_id,v_payment.accounting_book_id,v_cash_account_id,v_payment.amount_minor,
      v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,
      case when p_correction_type='allocation_correction' then 'Allocation correction control entry' else 'Manual payment economic effect reversed' end
    );
  end if;

  v_new_status := case p_correction_type
    when 'return' then 'returned'::public.payment_status
    when 'reversal' then 'reversed'::public.payment_status
    else v_payment.status end;
  v_new_version := v_payment.version+1;
  update public.payments p set
    status=v_new_status,
    version=v_new_version,
    manual_reason=case when p_correction_type='metadata_correction' then v_new_manual_reason else p.manual_reason end,
    manual_external_reference=case when p_correction_type='metadata_correction' then v_new_external_reference else p.manual_external_reference end
  where p.id=v_payment.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationId',pa.id,'chargeId',pa.charge_id,'amountMinor',pa.amount_minor
  ) order by pa.charge_id,pa.allocated_at),'[]'::jsonb)
  into v_after_allocations from public.payment_allocations pa
  where pa.payment_id=v_payment.id and pa.reversed_at is null;

  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,before_data,after_data
  ) values (
    v_payment.organization_id,v_actor_id,'user','payment.corrected','payment',v_payment.id,v_correlation_id,trim(p_reason),
    jsonb_build_object('status',v_payment.status,'version',v_payment.version,'manualReason',v_payment.manual_reason,'externalReference',v_payment.manual_external_reference,'allocations',v_before_allocations),
    jsonb_build_object('correctionType',p_correction_type,'status',v_new_status,'version',v_new_version,'manualReason',case when p_correction_type='metadata_correction' then v_new_manual_reason else v_payment.manual_reason end,'externalReference',case when p_correction_type='metadata_correction' then v_new_external_reference else v_payment.manual_external_reference end,'allocations',v_after_allocations,'correctiveJournalTransactionId',v_corrective_journal_id,'correctedAt',v_corrected_at)
  );
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (v_payment.organization_id,'payment.corrected','payment',v_payment.id,v_correlation_id,jsonb_build_object(
    'paymentId',v_payment.id,'correctionType',p_correction_type,'paymentStatus',v_new_status,'version',v_new_version,
    'correctiveJournalTransactionId',v_corrective_journal_id,'correctedAt',v_corrected_at
  ));

  v_response := jsonb_build_object(
    'paymentId',v_payment.id,'correctionType',p_correction_type,'paymentStatus',v_new_status,'version',v_new_version,
    'correctiveJournalTransactionId',v_corrective_journal_id,'correctedAt',v_corrected_at
  );
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='payment',resource_id=v_payment.id,completed_at=now()
  where r.organization_id=v_payment.organization_id and r.actor_scope=v_actor_scope
    and r.route='ReverseOrCorrectPayment' and r.idempotency_key=trim(p_idempotency_key);
  return v_response;
end;
$$;

commit;
