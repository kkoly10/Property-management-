begin;

-- Management fees. Owner statements have always shown account 4100 as the management fee and
-- subtracted it from what the owner is owed (20260724022357), but nothing posted to 4100, so every
-- statement showed a zero fee. This adds a fee policy per property and a command that posts the
-- fee for a statement period.
--
-- Journal template (spec 03 has none for fees; this one follows how statements accrue owner money):
--   Dr 3905 Owner distribution clearing   (property_id set)
--   Cr 4100 Management fee income         (property_id set)
-- The statement reads 4100 as the fee, so the owner's net drops by exactly the fee, and finalizing
-- the statement accrues that smaller net from 3905 into 2100 owner payable. Debiting 2100 here
-- instead would take the fee from the owner twice. The fee stays in the book as the manager's income.
--
-- "Percent of income" uses the statement's own income figure for the property: every revenue and
-- contra-revenue leg other than 4100, credit less debit, effective inside the period. The fee is
-- posted at property level and the statement splits it across co-owners like every other line.

create table private.management_fee_policies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  property_id uuid not null,
  version integer not null check (version>0),
  fee_kind text not null check (fee_kind in ('none','percent_of_income','flat_per_period')),
  rate_bps integer check (rate_bps between 1 and 5000),
  flat_minor bigint check (flat_minor between 1 and 100000000000),
  set_by uuid not null references auth.users(id) on delete restrict,
  set_at timestamptz not null default now(),
  unique (organization_id,property_id,version),
  unique (organization_id,id),
  foreign key (organization_id,property_id) references public.properties(organization_id,id) on delete restrict,
  check ((fee_kind='percent_of_income')=(rate_bps is not null)),
  check ((fee_kind='flat_per_period')=(flat_minor is not null))
);

create table private.management_fee_postings (
  id uuid primary key,
  organization_id uuid not null,
  property_id uuid not null,
  accounting_book_id uuid not null,
  policy_id uuid not null,
  period_start date not null,
  period_end date not null,
  basis_minor bigint,
  amount_minor bigint not null check (amount_minor>0),
  currency_code char(3) not null check (currency_code in ('USD','CAD','MXN')),
  journal_transaction_id uuid not null unique,
  posted_by uuid not null references auth.users(id) on delete restrict,
  posted_at timestamptz not null default now(),
  reversal_journal_transaction_id uuid unique,
  reversal_reason text check (reversal_reason is null or length(reversal_reason) between 1 and 500),
  reversed_by uuid references auth.users(id) on delete restrict,
  reversed_at timestamptz,
  unique (organization_id,id),
  foreign key (organization_id,property_id) references public.properties(organization_id,id) on delete restrict,
  foreign key (organization_id,accounting_book_id) references public.accounting_books(organization_id,id) on delete restrict,
  foreign key (organization_id,policy_id) references private.management_fee_policies(organization_id,id) on delete restrict,
  foreign key (organization_id,journal_transaction_id) references public.journal_transactions(organization_id,id) on delete restrict,
  foreign key (organization_id,reversal_journal_transaction_id) references public.journal_transactions(organization_id,id) on delete restrict,
  check (period_end>=period_start and period_end-period_start<=366),
  check ((reversal_journal_transaction_id is null)=(reversed_at is null)
    and (reversed_at is null)=(reversed_by is null) and (reversed_at is null)=(reversal_reason is null))
);
create index management_fee_postings_active_idx on private.management_fee_postings(property_id,period_start,period_end)
  where reversal_journal_transaction_id is null;
revoke all on table private.management_fee_policies,private.management_fee_postings from public,anon,authenticated;

-- What the policy charges for one period: the statement's income for the property, and the fee.
create function private.management_fee_quote(
  p_organization_id uuid,p_property_id uuid,p_book_id uuid,p_period_start date,p_period_end date,
  p_fee_kind text,p_rate_bps integer,p_flat_minor bigint,
  out basis_minor bigint,out amount_minor bigint
) language sql stable set search_path='' as $$
  with income as (
    select coalesce(sum(e.credit_minor-e.debit_minor),0)::bigint as basis
    from public.journal_entries e
    join public.journal_transactions j on j.organization_id=e.organization_id and j.id=e.journal_transaction_id
      and j.accounting_book_id=e.accounting_book_id
    join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
      and a.accounting_book_id=e.accounting_book_id
    where e.organization_id=p_organization_id and e.accounting_book_id=p_book_id and e.property_id=p_property_id
      and j.effective_date between p_period_start and p_period_end
      and a.account_class in ('revenue','contra_revenue') and a.account_code<>'4100'
  )
  select case when p_fee_kind='percent_of_income' then i.basis end,
    case p_fee_kind
      when 'percent_of_income' then greatest(round(i.basis::numeric*p_rate_bps/10000),0)::bigint
      when 'flat_per_period' then p_flat_minor
      else 0 end
  from income i
$$;
revoke all on function private.management_fee_quote(uuid,uuid,uuid,date,date,text,integer,bigint)
  from public,anon,authenticated,service_role;

create function private.management_fee_posting_json(p_posting_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('postingId',p.id,'periodStart',p.period_start,'periodEnd',p.period_end,
    'basisMinor',p.basis_minor,'amountMinor',p.amount_minor,'currencyCode',p.currency_code,
    'journalTransactionId',p.journal_transaction_id,'postedAt',p.posted_at,
    'reversedAt',p.reversed_at,'reversalReason',p.reversal_reason)
  from private.management_fee_postings p where p.id=p_posting_id
$$;
revoke all on function private.management_fee_posting_json(uuid) from public,anon,authenticated,service_role;

create function public.get_property_management_fee(
  p_organization_id uuid,p_property_id uuid,p_period_start date,p_period_end date
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_property public.properties%rowtype;
  v_policy private.management_fee_policies%rowtype;
  v_currency char(3);
  v_today date;
  v_basis bigint;
  v_amount bigint;
  v_overlap uuid;
  v_reason text;
begin
  if auth.uid() is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  select p.* into v_property from public.properties p where p.id=p_property_id and p.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='PROPERTY_NOT_FOUND'; end if;
  if not (private.has_property_access(p_property_id,'finance.read') or private.has_property_access(p_property_id,'finance.manage')) then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  select b.functional_currency_code into v_currency from public.accounting_books b
  where b.organization_id=p_organization_id and b.id=v_property.accounting_book_id;
  v_today:=(now() at time zone v_property.time_zone)::date;
  select * into v_policy from private.management_fee_policies m
  where m.organization_id=p_organization_id and m.property_id=p_property_id order by m.version desc limit 1;

  if p_period_start is null or p_period_end is null or p_period_end<p_period_start or p_period_end-p_period_start>366 then
    v_reason:='invalid_period';
  elsif p_period_end>v_today then
    v_reason:='period_not_over';
  elsif v_policy.id is null or v_policy.fee_kind='none' then
    v_reason:='no_policy';
  else
    select f.id into v_overlap from private.management_fee_postings f
    where f.organization_id=p_organization_id and f.property_id=p_property_id and f.reversal_journal_transaction_id is null
      and daterange(f.period_start,f.period_end,'[]') && daterange(p_period_start,p_period_end,'[]')
    order by f.period_start limit 1;
    select q.basis_minor,q.amount_minor into v_basis,v_amount
    from private.management_fee_quote(p_organization_id,p_property_id,v_property.accounting_book_id,
      p_period_start,p_period_end,v_policy.fee_kind,v_policy.rate_bps,v_policy.flat_minor) q;
    v_reason:=case when v_overlap is not null then 'already_posted' when v_amount<=0 then 'nothing_due' end;
  end if;

  return jsonb_build_object(
    'propertyId',p_property_id,'propertyName',v_property.name,'currencyCode',v_currency,'localToday',v_today,
    'canManage',private.has_property_access(p_property_id,'finance.manage') and private.has_property_access(p_property_id,'owner.manage'),
    'policy',case when v_policy.id is null then null else jsonb_build_object('version',v_policy.version,'feeKind',v_policy.fee_kind,
      'rateBps',v_policy.rate_bps,'flatMinor',v_policy.flat_minor,'setAt',v_policy.set_at) end,
    'quote',jsonb_build_object('periodStart',p_period_start,'periodEnd',p_period_end,
      'basisMinor',v_basis,'amountMinor',coalesce(v_amount,0),
      'postable',v_reason is null,'blockedReason',v_reason,
      'overlappingPosting',case when v_overlap is null then null else private.management_fee_posting_json(v_overlap) end),
    'postings',coalesce((select jsonb_agg(private.management_fee_posting_json(f.id) order by f.period_end desc,f.posted_at desc)
      from (select f.id,f.period_end,f.posted_at from private.management_fee_postings f
        where f.organization_id=p_organization_id and f.property_id=p_property_id
        order by f.period_end desc,f.posted_at desc limit 24) f),'[]'::jsonb));
end;
$$;
revoke all on function public.get_property_management_fee(uuid,uuid,date,date) from public,anon,authenticated,service_role;
grant execute on function public.get_property_management_fee(uuid,uuid,date,date) to authenticated;

create function public.set_management_fee_policy(
  p_organization_id uuid,p_property_id uuid,p_fee_kind text,p_rate_bps integer,p_flat_minor bigint,
  p_expected_version integer,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor_id uuid:=auth.uid();
  v_property public.properties%rowtype;
  v_current private.management_fee_policies%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_request_hash text;
  v_correlation_id uuid:=gen_random_uuid();
  v_policy_id uuid:=gen_random_uuid();
  v_version integer;
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_organization_id is null or p_property_id is null or p_expected_version is null or p_expected_version<0
    or p_fee_kind is null or p_fee_kind not in ('none','percent_of_income','flat_per_period')
    or (p_fee_kind='percent_of_income') is distinct from (p_rate_bps is not null)
    or (p_fee_kind='flat_per_period') is distinct from (p_flat_minor is not null)
    or (p_rate_bps is not null and p_rate_bps not between 1 and 5000)
    or (p_flat_minor is not null and p_flat_minor not between 1 and 100000000000) then
    raise exception using errcode='22023',message='INVALID_MANAGEMENT_FEE_POLICY';
  end if;

  select p.* into v_property from public.properties p where p.id=p_property_id and p.organization_id=p_organization_id for update;
  if not found then raise exception using errcode='P0002',message='PROPERTY_NOT_FOUND'; end if;
  if not private.has_property_access(p_property_id,'finance.manage') or not private.has_property_access(p_property_id,'owner.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash:=encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,'propertyId',p_property_id,
    'feeKind',p_fee_kind,'rateBps',p_rate_bps,'flatMinor',p_flat_minor,'expectedVersion',p_expected_version)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetManagementFeePolicy' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select * into v_current from private.management_fee_policies m
  where m.organization_id=p_organization_id and m.property_id=p_property_id order by m.version desc limit 1;
  if coalesce(v_current.version,0)<>p_expected_version then
    raise exception using errcode='40001',message='VERSION_CONFLICT';
  end if;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'SetManagementFeePolicy',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  v_version:=coalesce(v_current.version,0)+1;
  insert into private.management_fee_policies(id,organization_id,property_id,version,fee_kind,rate_bps,flat_minor,set_by)
  values (v_policy_id,p_organization_id,p_property_id,v_version,p_fee_kind,p_rate_bps,p_flat_minor,v_actor_id);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
  values (p_organization_id,v_actor_id,'user','management_fee.policy_set','property',p_property_id,v_correlation_id,
    case when v_current.id is null then null else jsonb_build_object('version',v_current.version,'feeKind',v_current.fee_kind,
      'rateBps',v_current.rate_bps,'flatMinor',v_current.flat_minor) end,
    jsonb_build_object('version',v_version,'feeKind',p_fee_kind,'rateBps',p_rate_bps,'flatMinor',p_flat_minor));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'management_fee.policy_set','property',p_property_id,v_correlation_id,
    jsonb_build_object('propertyId',p_property_id,'version',v_version,'feeKind',p_fee_kind));

  v_response:=jsonb_build_object('propertyId',p_property_id,'version',v_version,'feeKind',p_fee_kind,
    'rateBps',p_rate_bps,'flatMinor',p_flat_minor);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='property',resource_id=p_property_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetManagementFeePolicy' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.set_management_fee_policy(uuid,uuid,text,integer,bigint,integer,text) from public,anon;
grant execute on function public.set_management_fee_policy(uuid,uuid,text,integer,bigint,integer,text) to authenticated;

-- The two ledger accounts a fee posts to, created on first use like every other posting command.
create function private.management_fee_accounts(p_organization_id uuid,p_book_id uuid,out clearing_id uuid,out fee_id uuid)
language plpgsql set search_path='' as $$
begin
  insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
  values (p_organization_id,p_book_id,'3905','Owner distribution clearing','equity','credit'),
    (p_organization_id,p_book_id,'4100','Management fee income','revenue','credit')
  on conflict (accounting_book_id,account_code) do nothing;
  select a.id into clearing_id from public.ledger_accounts a where a.accounting_book_id=p_book_id and a.account_code='3905'
    and a.account_class='equity' and a.normal_balance='credit' and a.status='active';
  if clearing_id is null then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='3905'; end if;
  select a.id into fee_id from public.ledger_accounts a where a.accounting_book_id=p_book_id and a.account_code='4100'
    and a.account_class='revenue' and a.normal_balance='credit' and a.status='active';
  if fee_id is null then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='4100'; end if;
end;
$$;
revoke all on function private.management_fee_accounts(uuid,uuid) from public,anon,authenticated,service_role;

create function public.post_management_fee(
  p_organization_id uuid,p_property_id uuid,p_period_start date,p_period_end date,
  p_expected_amount_minor bigint,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor_id uuid:=auth.uid();
  v_property public.properties%rowtype;
  v_policy private.management_fee_policies%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_request_hash text;
  v_correlation_id uuid:=gen_random_uuid();
  v_posting_id uuid:=gen_random_uuid();
  v_journal_id uuid:=gen_random_uuid();
  v_currency char(3);
  v_today date;
  v_basis bigint;
  v_amount bigint;
  v_clearing_id uuid;
  v_fee_id uuid;
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_organization_id is null or p_property_id is null or p_expected_amount_minor is null or p_expected_amount_minor<=0 then
    raise exception using errcode='22023',message='INVALID_MANAGEMENT_FEE';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end<p_period_start or p_period_end-p_period_start>366 then
    raise exception using errcode='22007',message='INVALID_MANAGEMENT_FEE_PERIOD';
  end if;

  select p.* into v_property from public.properties p where p.id=p_property_id and p.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='PROPERTY_NOT_FOUND'; end if;
  if not private.has_property_access(p_property_id,'finance.manage') or not private.has_property_access(p_property_id,'owner.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  -- One fee command at a time per property, so two overlapping periods cannot both pass the check below.
  perform pg_advisory_xact_lock(hashtextextended('management-fee:'||p_property_id::text,0));

  v_request_hash:=encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,'propertyId',p_property_id,
    'periodStart',p_period_start,'periodEnd',p_period_end,'expectedAmountMinor',p_expected_amount_minor)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='PostManagementFee' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  v_today:=(now() at time zone v_property.time_zone)::date;
  if p_period_end>v_today then raise exception using errcode='22007',message='MANAGEMENT_FEE_PERIOD_NOT_OVER'; end if;
  select * into v_policy from private.management_fee_policies m
  where m.organization_id=p_organization_id and m.property_id=p_property_id order by m.version desc limit 1;
  if v_policy.id is null or v_policy.fee_kind='none' then
    raise exception using errcode='23514',message='NO_MANAGEMENT_FEE_POLICY';
  end if;
  if exists (select 1 from private.management_fee_postings f
    where f.organization_id=p_organization_id and f.property_id=p_property_id and f.reversal_journal_transaction_id is null
      and daterange(f.period_start,f.period_end,'[]') && daterange(p_period_start,p_period_end,'[]')) then
    raise exception using errcode='23505',message='MANAGEMENT_FEE_PERIOD_OVERLAP';
  end if;
  select q.basis_minor,q.amount_minor into v_basis,v_amount
  from private.management_fee_quote(p_organization_id,p_property_id,v_property.accounting_book_id,
    p_period_start,p_period_end,v_policy.fee_kind,v_policy.rate_bps,v_policy.flat_minor) q;
  if v_amount<=0 then raise exception using errcode='23514',message='NO_MANAGEMENT_FEE_DUE'; end if;
  -- The person approved a specific amount; if income moved since they looked, they must look again.
  if v_amount<>p_expected_amount_minor then
    raise exception using errcode='40001',message='MANAGEMENT_FEE_CHANGED';
  end if;
  select b.functional_currency_code into v_currency from public.accounting_books b
  where b.organization_id=p_organization_id and b.id=v_property.accounting_book_id;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'PostManagementFee',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  select a.clearing_id,a.fee_id into v_clearing_id,v_fee_id
  from private.management_fee_accounts(p_organization_id,v_property.accounting_book_id) a;
  insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,transaction_type,
    effective_date,source_type,source_id,idempotency_key,currency_code,correlation_id,created_by,metadata)
  values (v_journal_id,p_organization_id,v_property.operating_entity_id,v_property.accounting_book_id,'management_fee',
    p_period_end,'management_fee_posting',v_posting_id,'management-fee:'||v_posting_id::text,v_currency,v_correlation_id,v_actor_id,
    jsonb_build_object('periodStart',p_period_start,'periodEnd',p_period_end,'policyVersion',v_policy.version,'basisMinor',v_basis));
  insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,memo)
  values (v_journal_id,p_organization_id,v_property.accounting_book_id,v_clearing_id,v_amount,p_property_id,
    'Management fee charged to owners');
  insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,memo)
  values (v_journal_id,p_organization_id,v_property.accounting_book_id,v_fee_id,v_amount,p_property_id,
    'Management fee income');
  insert into private.management_fee_postings(id,organization_id,property_id,accounting_book_id,policy_id,period_start,period_end,
    basis_minor,amount_minor,currency_code,journal_transaction_id,posted_by)
  values (v_posting_id,p_organization_id,p_property_id,v_property.accounting_book_id,v_policy.id,p_period_start,p_period_end,
    v_basis,v_amount,v_currency,v_journal_id,v_actor_id);

  v_response:=private.management_fee_posting_json(v_posting_id);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor_id,'user','management_fee.posted','property',p_property_id,v_correlation_id,v_response);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'management_fee.posted','property',p_property_id,v_correlation_id,
    jsonb_build_object('propertyId',p_property_id,'postingId',v_posting_id,'amountMinor',v_amount,
      'periodStart',p_period_start,'periodEnd',p_period_end));

  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='management_fee_posting',resource_id=v_posting_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='PostManagementFee' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.post_management_fee(uuid,uuid,date,date,bigint,text) from public,anon;
grant execute on function public.post_management_fee(uuid,uuid,date,date,bigint,text) to authenticated;

create function public.reverse_management_fee(
  p_organization_id uuid,p_posting_id uuid,p_reason text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor_id uuid:=auth.uid();
  v_reason text:=nullif(regexp_replace(trim(coalesce(p_reason,'')),'\s+',' ','g'),'');
  v_posting private.management_fee_postings%rowtype;
  v_original public.journal_transactions%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_request_hash text;
  v_correlation_id uuid:=gen_random_uuid();
  v_journal_id uuid:=gen_random_uuid();
  v_clearing_id uuid;
  v_fee_id uuid;
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_organization_id is null or p_posting_id is null or v_reason is null or length(v_reason)>500 then
    raise exception using errcode='22023',message='INVALID_MANAGEMENT_FEE_REVERSAL';
  end if;

  select f.* into v_posting from private.management_fee_postings f
  where f.organization_id=p_organization_id and f.id=p_posting_id for update;
  if not found then raise exception using errcode='P0002',message='MANAGEMENT_FEE_NOT_FOUND'; end if;
  if not private.has_property_access(v_posting.property_id,'finance.manage') or not private.has_property_access(v_posting.property_id,'owner.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash:=encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,'postingId',p_posting_id,
    'reason',v_reason)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='ReverseManagementFee' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;
  if v_posting.reversal_journal_transaction_id is not null then
    raise exception using errcode='23514',message='MANAGEMENT_FEE_ALREADY_REVERSED';
  end if;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'ReverseManagementFee',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  select j.* into strict v_original from public.journal_transactions j
  where j.organization_id=p_organization_id and j.id=v_posting.journal_transaction_id;
  select a.clearing_id,a.fee_id into v_clearing_id,v_fee_id
  from private.management_fee_accounts(p_organization_id,v_posting.accounting_book_id) a;
  -- Same effective date as the fee, so the period it was charged in nets back to zero.
  insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,transaction_type,
    effective_date,source_type,source_id,idempotency_key,currency_code,correlation_id,reversal_of_transaction_id,created_by,metadata)
  values (v_journal_id,p_organization_id,v_original.operating_entity_id,v_posting.accounting_book_id,'management_fee_reversal',
    v_original.effective_date,'management_fee_posting',v_posting.id,'management-fee-reversal:'||v_posting.id::text,v_posting.currency_code,
    v_correlation_id,v_original.id,v_actor_id,jsonb_build_object('reason',v_reason));
  insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,memo)
  values (v_journal_id,p_organization_id,v_posting.accounting_book_id,v_fee_id,v_posting.amount_minor,v_posting.property_id,
    'Reverse management fee income');
  insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,memo)
  values (v_journal_id,p_organization_id,v_posting.accounting_book_id,v_clearing_id,v_posting.amount_minor,v_posting.property_id,
    'Reverse management fee charged to owners');
  update private.management_fee_postings f set reversal_journal_transaction_id=v_journal_id,reversal_reason=v_reason,
    reversed_by=v_actor_id,reversed_at=now()
  where f.id=v_posting.id;

  v_response:=private.management_fee_posting_json(v_posting.id);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor_id,'user','management_fee.reversed','property',v_posting.property_id,v_correlation_id,v_response);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'management_fee.reversed','property',v_posting.property_id,v_correlation_id,
    jsonb_build_object('propertyId',v_posting.property_id,'postingId',v_posting.id,'amountMinor',v_posting.amount_minor));

  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='management_fee_posting',resource_id=v_posting.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='ReverseManagementFee' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.reverse_management_fee(uuid,uuid,text,text) from public,anon;
grant execute on function public.reverse_management_fee(uuid,uuid,text,text) to authenticated;

commit;
