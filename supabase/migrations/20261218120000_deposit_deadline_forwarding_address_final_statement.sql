begin;

-- Move-out: the deposit deadline, where to send the refund, and the itemized final statement.
--
-- US deadlines to return a deposit (or explain why not) run from about 14 to 60 days, 30 being most
-- common, and in several states the clock starts only once the tenant gives a forwarding address. A
-- landlord who misses the itemized statement often forfeits every deduction. Crecy does not encode any
-- state's law: each property carries the number of days and the start rule its staff chose, and the app
-- tracks the date, reminds the person who recorded the move-out, and produces the statement.
--
-- The statement is a snapshot. Issuing it freezes what the resident was told; a later correction is a
-- new version, never an edit, so the record of what was sent and when survives.

alter table public.properties
  add column if not exists deposit_return_days smallint check (deposit_return_days between 1 and 90),
  add column if not exists deposit_clock_start text not null default 'move_out'
    check (deposit_clock_start in ('move_out','later_of_move_out_and_address'));

create table private.tenancy_forwarding_addresses (
  tenancy_id uuid primary key,
  organization_id uuid not null,
  address text not null check (length(address) between 10 and 500),
  provided_by uuid not null references auth.users(id) on delete restrict,
  provided_by_kind text not null check (provided_by_kind in ('resident','staff')),
  provided_at timestamptz not null default now(),
  first_provided_at timestamptz not null default now(),
  version integer not null default 1 check (version>0),
  foreign key (organization_id,tenancy_id) references public.tenancies(organization_id,id) on delete restrict
);
alter table private.tenancy_forwarding_addresses enable row level security;
revoke all on private.tenancy_forwarding_addresses from public,anon,authenticated,service_role;

create table private.tenancy_final_statements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  tenancy_id uuid not null,
  version integer not null check (version>0),
  issued_at timestamptz not null default now(),
  issued_by uuid not null references auth.users(id) on delete restrict,
  statement jsonb not null,
  unique (organization_id,tenancy_id,version),
  foreign key (organization_id,tenancy_id) references public.tenancies(organization_id,id) on delete restrict
);
alter table private.tenancy_final_statements enable row level security;
revoke all on private.tenancy_final_statements from public,anon,authenticated,service_role;
create trigger tenancy_final_statements_append_only before update or delete on private.tenancy_final_statements
  for each row execute function private.prevent_financial_mutation();

-- When the deposit is due back, or null while the property has no rule or the home is not handed back.
create function private.deposit_return_deadline(p_org uuid,p_tenancy uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when c.returned_on is null or p.deposit_return_days is null then null else
    jsonb_build_object(
      'days',p.deposit_return_days,'clockStart',p.deposit_clock_start,
      'waitingForAddress',p.deposit_clock_start='later_of_move_out_and_address' and f.first_provided_at is null,
      'startsOn',case when p.deposit_clock_start='move_out' then c.returned_on
        when f.first_provided_at is not null then greatest(c.returned_on,(f.first_provided_at at time zone p.time_zone)::date) end,
      'dueOn',case when p.deposit_clock_start='move_out' then c.returned_on+p.deposit_return_days::integer
        when f.first_provided_at is not null
          then greatest(c.returned_on,(f.first_provided_at at time zone p.time_zone)::date)+p.deposit_return_days::integer end)
  end
  from public.tenancies t
  join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
  left join private.tenancy_closeouts c on c.organization_id=t.organization_id and c.tenancy_id=t.id and c.state='returned'
  left join private.tenancy_forwarding_addresses f on f.organization_id=t.organization_id and f.tenancy_id=t.id
  where t.organization_id=p_org and t.id=p_tenancy
$$;
revoke all on function private.deposit_return_deadline(uuid,uuid) from public,anon,authenticated,service_role;

-- The statement as it would read if issued now: the deposit register (corrected entries left out),
-- the account balance from receivable 1100, and the open charges behind it.
create function private.build_tenancy_final_statement(p_org uuid,p_tenancy uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_account public.receivable_accounts%rowtype;
  v_returned_on date;
  v_deposit jsonb;
  v_account_json jsonb;
begin
  select t.* into v_tenancy from public.tenancies t where t.organization_id=p_org and t.id=p_tenancy;
  if not found then return null; end if;
  select p.* into strict v_property from public.properties p where p.organization_id=p_org and p.id=v_tenancy.property_id;
  select a.* into strict v_account from public.receivable_accounts a where a.organization_id=p_org and a.id=v_tenancy.receivable_account_id;
  select c.returned_on into v_returned_on from private.tenancy_closeouts c
    where c.organization_id=p_org and c.tenancy_id=p_tenancy and c.state='returned';

  with entries as (
    select e.*,exists(select 1 from private.tenancy_deposit_entries x where x.target_id=e.id and x.kind='correction') as corrected
    from private.tenancy_deposit_entries e where e.organization_id=p_org and e.tenancy_id=p_tenancy
  ), live as (select * from entries where not corrected)
  select jsonb_build_object(
    'receivedMinor',coalesce(sum(amount_minor) filter (where kind='receipt'),0),
    'deductions',coalesce(jsonb_agg(jsonb_build_object('kind',kind,'detail',detail,'amountMinor',amount_minor,'effectiveOn',effective_on)
      order by effective_on,version) filter (where kind in ('deduction','other')),'[]'::jsonb),
    'deductedMinor',coalesce(sum(amount_minor) filter (where kind in ('deduction','other')),0),
    'refunds',coalesce(jsonb_agg(jsonb_build_object('amountMinor',amount_minor,'effectiveOn',effective_on,'reference',reference)
      order by effective_on,version) filter (where kind='refund'),'[]'::jsonb),
    'refundedMinor',coalesce(sum(amount_minor) filter (where kind='refund'),0),
    'heldMinor',coalesce(sum(amount_minor) filter (where kind='receipt'),0)
      -coalesce(sum(amount_minor) filter (where kind in ('refund','deduction','other')),0))
  into v_deposit from live;

  v_account_json := jsonb_build_object(
    'balanceMinor',(select coalesce(sum(j.debit_minor-j.credit_minor),0)
      from public.journal_entries j join public.ledger_accounts a
        on a.organization_id=j.organization_id and a.accounting_book_id=j.accounting_book_id
        and a.id=j.ledger_account_id and a.account_code='1100'
      where j.organization_id=p_org and j.accounting_book_id=v_account.accounting_book_id and j.receivable_account_id=v_account.id),
    'openCharges',coalesce((select jsonb_agg(jsonb_build_object('description',c.description,'dueDate',c.due_date,
        'remainingMinor',c.amount_minor-coalesce((select sum(pa.amount_minor) from public.payment_allocations pa
          where pa.organization_id=c.organization_id and pa.charge_id=c.id and pa.reversed_at is null),0))
        order by c.due_date,c.id)
      from public.charges c where c.organization_id=p_org and c.tenancy_id=p_tenancy
        and c.receivable_account_id=v_account.id and c.status in ('open','partially_paid')),'[]'::jsonb));

  return jsonb_build_object(
    'tenancyId',v_tenancy.id,
    'householdName',(select h.display_name from public.households h where h.organization_id=p_org and h.id=v_tenancy.household_id),
    'propertyName',v_property.name,
    'propertyAddress',concat_ws(', ',nullif(v_property.address_line1,''),nullif(v_property.address_line2,''),
      nullif(v_property.locality,''),nullif(concat_ws(' ',nullif(v_property.subdivision_code,''),nullif(v_property.postal_code,'')),'')),
    'unitCode',(select u.unit_code from public.units u where u.organization_id=p_org and u.id=v_tenancy.unit_id),
    'currencyCode',v_account.currency_code,
    'movedOutOn',v_returned_on,
    'preparedOn',(now() at time zone v_property.time_zone)::date,
    'forwardingAddress',(select f.address from private.tenancy_forwarding_addresses f
      where f.organization_id=p_org and f.tenancy_id=p_tenancy),
    'deadline',private.deposit_return_deadline(p_org,p_tenancy),
    'deposit',v_deposit,
    'account',v_account_json);
end;
$$;
revoke all on function private.build_tenancy_final_statement(uuid,uuid) from public,anon,authenticated,service_role;

create function public.set_property_deposit_rule(
  p_organization_id uuid,
  p_property_id uuid,
  p_return_days integer,
  p_clock_start text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_property public.properties%rowtype;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_changed boolean;
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_return_days is not null and p_return_days not between 1 and 90 then
    raise exception using errcode='23514',message='INVALID_DEPOSIT_RETURN_DAYS';
  end if;
  if p_clock_start is null or p_clock_start not in ('move_out','later_of_move_out_and_address') then
    raise exception using errcode='23514',message='INVALID_DEPOSIT_CLOCK_START';
  end if;
  select p.* into v_property from public.properties p where p.organization_id=p_organization_id and p.id=p_property_id;
  if not found then raise exception using errcode='P0002',message='PROPERTY_NOT_FOUND'; end if;
  if not (private.has_property_access(v_property.id,'property.manage') or private.has_property_access(v_property.id,'lease.manage')) then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,'propertyId',p_property_id,
    'returnDays',p_return_days,'clockStart',p_clock_start)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetPropertyDepositRule' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select p.* into v_property from public.properties p where p.id=p_property_id for update;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'SetPropertyDepositRule',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  v_changed := v_property.deposit_return_days is distinct from p_return_days
    or v_property.deposit_clock_start is distinct from p_clock_start;
  if v_changed then
    update public.properties set deposit_return_days=p_return_days,deposit_clock_start=p_clock_start,version=version+1
    where id=v_property.id;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (p_organization_id,v_actor_id,'user','property.deposit_rule_changed','property',v_property.id,v_correlation_id,
      jsonb_build_object('returnDays',v_property.deposit_return_days,'clockStart',v_property.deposit_clock_start),
      jsonb_build_object('returnDays',p_return_days,'clockStart',p_clock_start));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'property.deposit_rule_changed','property',v_property.id,v_correlation_id,
      jsonb_build_object('propertyId',v_property.id,'returnDays',p_return_days,'clockStart',p_clock_start));
  end if;

  v_response := jsonb_build_object('propertyId',v_property.id,'returnDays',p_return_days,'clockStart',p_clock_start,'changed',v_changed);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='property',resource_id=v_property.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetPropertyDepositRule' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.set_property_deposit_rule(uuid,uuid,integer,text,text) from public,anon;
grant execute on function public.set_property_deposit_rule(uuid,uuid,integer,text,text) to authenticated;

-- A resident of the tenancy, or staff who manage its lease, records where to send the deposit.
create function public.set_tenancy_forwarding_address(
  p_tenancy_id uuid,
  p_address text,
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
  v_found boolean;
  v_kind text;
  v_address text;
  v_lines integer;
  v_existing private.tenancy_forwarding_addresses%rowtype;
  v_had_address boolean;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_changed boolean;
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  select string_agg(btrim(regexp_replace(x.line,'\s+',' ','g')),E'\n' order by x.n),count(*)
  into v_address,v_lines
  from unnest(string_to_array(replace(coalesce(p_address,''),E'\r',''),E'\n')) with ordinality as x(line,n)
  where btrim(x.line)<>'';
  if v_address is null or length(v_address) not between 10 and 500 or v_lines>8 then
    raise exception using errcode='23514',message='INVALID_FORWARDING_ADDRESS';
  end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id;
  v_found := found;
  if v_found and private.has_property_access(v_tenancy.property_id,'lease.manage') then v_kind := 'staff';
  elsif v_found and private.can_access_tenancy_finances(v_tenancy.id,v_actor_id) then v_kind := 'resident';
  else raise exception using errcode='42501',message='TENANCY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object('tenancyId',v_tenancy.id,'address',v_address)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=v_tenancy.organization_id and r.actor_user_id=v_actor_id
    and r.route='SetTenancyForwardingAddress' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if v_tenancy.status not in ('active','notice_given','move_out_in_progress','closed') then
    raise exception using errcode='23514',message='TENANCY_NOT_ELIGIBLE';
  end if;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (v_tenancy.organization_id,v_actor_id,'SetTenancyForwardingAddress',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  select f.* into v_existing from private.tenancy_forwarding_addresses f where f.tenancy_id=v_tenancy.id for update;
  v_had_address := found;
  v_changed := not v_had_address or v_existing.address is distinct from v_address;
  if v_changed then
    insert into private.tenancy_forwarding_addresses(tenancy_id,organization_id,address,provided_by,provided_by_kind)
    values (v_tenancy.id,v_tenancy.organization_id,v_address,v_actor_id,v_kind)
    on conflict (tenancy_id) do update set address=excluded.address,provided_by=excluded.provided_by,
      provided_by_kind=excluded.provided_by_kind,provided_at=now(),
      version=private.tenancy_forwarding_addresses.version+1;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (v_tenancy.organization_id,v_actor_id,'user','tenancy.forwarding_address_set','tenancy',v_tenancy.id,v_correlation_id,
      case when v_had_address then jsonb_build_object('address',v_existing.address) end,
      jsonb_build_object('address',v_address,'providedByKind',v_kind));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (v_tenancy.organization_id,'tenancy.forwarding_address_set','tenancy',v_tenancy.id,v_correlation_id,
      jsonb_build_object('tenancyId',v_tenancy.id,'providedByKind',v_kind));
  end if;

  select f.* into v_existing from private.tenancy_forwarding_addresses f where f.tenancy_id=v_tenancy.id;
  v_response := jsonb_build_object('tenancyId',v_tenancy.id,'providedByKind',v_existing.provided_by_kind,
    'providedAt',v_existing.provided_at,'firstProvidedAt',v_existing.first_provided_at,'changed',v_changed);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='tenancy',resource_id=v_tenancy.id,completed_at=now()
  where r.organization_id=v_tenancy.organization_id and r.actor_user_id=v_actor_id
    and r.route='SetTenancyForwardingAddress' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.set_tenancy_forwarding_address(uuid,text,text) from public,anon;
grant execute on function public.set_tenancy_forwarding_address(uuid,text,text) to authenticated;

create function public.issue_tenancy_final_statement(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_note text,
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
  v_note text := nullif(btrim(coalesce(p_note,'')),'');
  v_returned boolean;
  v_version integer;
  v_statement jsonb;
  v_statement_id uuid := gen_random_uuid();
  v_issued_at timestamptz := now();
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if v_note is not null and length(v_note)>1000 then
    raise exception using errcode='23514',message='INVALID_STATEMENT_NOTE';
  end if;
  select t.* into v_tenancy from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id;
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,'tenancyId',p_tenancy_id,
    'note',v_note)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='IssueTenancyFinalStatement' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  perform 1 from private.tenancy_closeouts c
    where c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id and c.state='returned' for update;
  v_returned := found;
  if not v_returned then raise exception using errcode='23514',message='MOVE_OUT_NOT_RECORDED'; end if;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'IssueTenancyFinalStatement',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  select coalesce(max(s.version),0)+1 into v_version from private.tenancy_final_statements s
    where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id;
  v_statement := private.build_tenancy_final_statement(p_organization_id,p_tenancy_id)
    ||jsonb_build_object('statementId',v_statement_id,'version',v_version,'issuedAt',v_issued_at,'note',v_note);
  insert into private.tenancy_final_statements(id,organization_id,tenancy_id,version,issued_at,issued_by,statement)
  values (v_statement_id,p_organization_id,p_tenancy_id,v_version,v_issued_at,v_actor_id,v_statement);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor_id,'user','tenancy.final_statement_issued','tenancy',p_tenancy_id,v_correlation_id,
    jsonb_build_object('statementId',v_statement_id,'version',v_version,
      'heldMinor',v_statement->'deposit'->'heldMinor','balanceMinor',v_statement->'account'->'balanceMinor'));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'tenancy.final_statement_issued','tenancy',p_tenancy_id,v_correlation_id,
    jsonb_build_object('tenancyId',p_tenancy_id,'statementId',v_statement_id,'version',v_version));

  v_response := jsonb_build_object('statementId',v_statement_id,'tenancyId',p_tenancy_id,'version',v_version,'issuedAt',v_issued_at);
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='tenancy',resource_id=p_tenancy_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='IssueTenancyFinalStatement' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.issue_tenancy_final_statement(uuid,uuid,text,text) from public,anon;
grant execute on function public.issue_tenancy_final_statement(uuid,uuid,text,text) to authenticated;

-- Staff read for the closeout page. Null when the caller sees neither the lease nor the money.
create function public.get_tenancy_move_out(p_organization_id uuid,p_tenancy_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_closeout private.tenancy_closeouts%rowtype;
  v_address private.tenancy_forwarding_addresses%rowtype;
  v_lease boolean;
  v_finance boolean;
  v_today date;
  v_deadline jsonb;
begin
  if auth.uid() is null then return null; end if;
  select t.* into v_tenancy from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id;
  if not found then return null; end if;
  v_lease := private.has_property_access(v_tenancy.property_id,'lease.read') or private.has_property_access(v_tenancy.property_id,'lease.manage');
  v_finance := private.has_property_access(v_tenancy.property_id,'finance.read') or private.has_property_access(v_tenancy.property_id,'finance.manage');
  if not v_lease and not v_finance then return null; end if;
  select p.* into strict v_property from public.properties p where p.organization_id=p_organization_id and p.id=v_tenancy.property_id;
  select c.* into v_closeout from private.tenancy_closeouts c where c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id;
  select f.* into v_address from private.tenancy_forwarding_addresses f where f.organization_id=p_organization_id and f.tenancy_id=p_tenancy_id;
  v_today := (now() at time zone v_property.time_zone)::date;
  v_deadline := private.deposit_return_deadline(p_organization_id,p_tenancy_id);
  return jsonb_build_object(
    'tenancyId',v_tenancy.id,'propertyId',v_property.id,'propertyName',v_property.name,
    'closeoutState',coalesce(v_closeout.state,'open'),'returnedOn',v_closeout.returned_on,'localToday',v_today,
    'rule',jsonb_build_object('returnDays',v_property.deposit_return_days,'clockStart',v_property.deposit_clock_start),
    'canEditRule',private.has_property_access(v_property.id,'property.manage') or private.has_property_access(v_property.id,'lease.manage'),
    'deadline',v_deadline,
    'daysLeft',case when v_deadline->>'dueOn' is not null then (v_deadline->>'dueOn')::date-v_today end,
    'forwardingAddress',case when v_address.tenancy_id is not null then jsonb_build_object('address',v_address.address,
      'providedAt',v_address.provided_at,'firstProvidedAt',v_address.first_provided_at,'providedByKind',v_address.provided_by_kind) end,
    'canRecordAddress',private.has_property_access(v_property.id,'lease.manage')
      and v_tenancy.status in ('active','notice_given','move_out_in_progress','closed'),
    'canIssue',private.has_property_access(v_property.id,'finance.manage') and coalesce(v_closeout.state,'open')='returned',
    'preview',case when v_finance and coalesce(v_closeout.state,'open')='returned'
      then private.build_tenancy_final_statement(p_organization_id,p_tenancy_id) end,
    'statements',case when v_finance then coalesce((select jsonb_agg(jsonb_build_object('statementId',s.id,'version',s.version,
      'issuedAt',s.issued_at) order by s.version desc) from private.tenancy_final_statements s
      where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id),'[]'::jsonb) else '[]'::jsonb end,
    'latestStatement',case when v_finance then (select s.statement from private.tenancy_final_statements s
      where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id order by s.version desc limit 1) end);
end;
$$;
revoke all on function public.get_tenancy_move_out(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_tenancy_move_out(uuid,uuid) to authenticated;

-- Resident read: every home of theirs that is being, or has been, handed back.
create function public.get_my_move_outs()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(item order by item->>'tenancyId'),'[]'::jsonb) from (
    select distinct on (t.id) jsonb_build_object(
      'tenancyId',t.id,'tenancyStatus',t.status,'propertyName',p.name,
      'unitCode',(select u.unit_code from public.units u where u.organization_id=t.organization_id and u.id=t.unit_id),
      'plannedReturnOn',c.planned_return_on,'returnedOn',c.returned_on,
      'forwardingAddress',f.address,'addressProvidedAt',f.provided_at,
      'dueOn',private.deposit_return_deadline(t.organization_id,t.id)->>'dueOn',
      'statement',(select s.statement from private.tenancy_final_statements s
        where s.organization_id=t.organization_id and s.tenancy_id=t.id order by s.version desc limit 1)) as item
    from public.tenancies t
    join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    join public.household_members hm on hm.organization_id=t.organization_id and hm.household_id=t.household_id
    join public.user_relationships ur on ur.organization_id=t.organization_id and ur.relationship_type='resident_person'
      and ur.relationship_id=hm.person_id and ur.user_id=(select auth.uid()) and ur.status='active'
    left join private.tenancy_closeouts c on c.organization_id=t.organization_id and c.tenancy_id=t.id
    left join private.tenancy_forwarding_addresses f on f.organization_id=t.organization_id and f.tenancy_id=t.id
    where (t.status in ('notice_given','move_out_in_progress','closed') or c.state in ('planned','returned'))
      and private.can_access_tenancy_finances(t.id,(select auth.uid()))
    order by t.id
  ) items
$$;
revoke all on function public.get_my_move_outs() from public,anon,service_role;
grant execute on function public.get_my_move_outs() to authenticated;

-- Everyone who can open the closed tenancy's statement: financially responsible members at hand-back.
create function private.tenancy_statement_recipients(p_org uuid,p_tenancy uuid)
returns table(user_id uuid,locale text)
language sql stable security definer set search_path = ''
as $$
  select distinct on (ur.user_id) ur.user_id,private.notification_locale(pr.locale)
  from public.tenancies t
  join private.tenancy_closeouts co on co.organization_id=t.organization_id and co.tenancy_id=t.id and co.state='returned'
  join public.household_members hm on hm.organization_id=t.organization_id and hm.household_id=t.household_id
    and hm.is_financially_responsible and hm.starts_on<=co.returned_on and (hm.ends_on is null or hm.ends_on>=co.returned_on)
  join public.user_relationships ur on ur.organization_id=t.organization_id
    and ur.relationship_type='resident_person' and ur.relationship_id=hm.person_id and ur.status='active'
  join public.profiles pr on pr.user_id=ur.user_id and pr.status='active'
  where t.organization_id=p_org and t.id=p_tenancy
  order by ur.user_id
$$;
revoke all on function private.tenancy_statement_recipients(uuid,uuid) from public,anon,authenticated,service_role;

create function private.queue_final_statement_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_statement jsonb;
  v_recipient record;
begin
  begin
    select s.statement into v_statement from private.tenancy_final_statements s
    where s.organization_id=new.organization_id and s.id=(new.payload->>'statementId')::uuid;
    if found then
      for v_recipient in select * from private.tenancy_statement_recipients(new.organization_id,new.aggregate_id) loop
        perform private.queue_operational_email(new.organization_id,'deposit_final_statement',v_recipient.user_id,v_recipient.locale,
          jsonb_build_object('tenancyId',new.aggregate_id,'propertyName',v_statement->>'propertyName','unitCode',v_statement->>'unitCode',
            'movedOutOn',v_statement->>'movedOutOn','version',v_statement->'version'),
          'ops:'||new.id::text||':'||v_recipient.user_id::text);
      end loop;
    end if;
  exception when others then
    raise warning 'OPERATIONAL_NOTIFICATION_SKIPPED %: %',new.event_type,sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function private.queue_final_statement_notification() from public,anon,authenticated,service_role;
create trigger queue_final_statement_notification after insert on private.outbox_events
  for each row when (new.event_type='tenancy.final_statement_issued')
  execute function private.queue_final_statement_notification();

-- Reminds the person who recorded the move-out: a week ahead, then on the day and for three days after,
-- until a final statement is issued. One email per stage per deadline.
create function public.queue_deposit_deadline_reminders(p_limit integer default 200)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_row record;
  v_stage text;
  v_inserted integer;
  v_count integer := 0;
begin
  if p_limit is null or p_limit<1 or p_limit>1000 then
    raise exception using errcode='22023',message='LIMIT_INVALID';
  end if;
  for v_row in
    select x.* from (
      select c.organization_id,c.tenancy_id,c.updated_by,p.name as property_name,
        (select u.unit_code from public.units u where u.organization_id=t.organization_id and u.id=t.unit_id) as unit_code,
        (select h.display_name from public.households h where h.organization_id=t.organization_id and h.id=t.household_id) as household_name,
        (private.deposit_return_deadline(c.organization_id,c.tenancy_id)->>'dueOn')::date as due_on,
        (now() at time zone p.time_zone)::date as today
      from private.tenancy_closeouts c
      join public.tenancies t on t.organization_id=c.organization_id and t.id=c.tenancy_id
      join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
      join public.organizations o on o.id=c.organization_id and o.status in ('trial','active')
      where c.state='returned' and p.deposit_return_days is not null
        and not exists(select 1 from private.tenancy_final_statements s
          where s.organization_id=c.organization_id and s.tenancy_id=c.tenancy_id)
    ) x
    where x.due_on is not null and x.due_on-x.today between -3 and 7
      and exists(select 1 from public.organization_memberships m where m.organization_id=x.organization_id
        and m.user_id=x.updated_by and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now()))
    order by x.due_on,x.tenancy_id
    limit p_limit
  loop
    v_stage := case when v_row.due_on-v_row.today>0 then 'ahead' else 'due' end;
    insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
    select v_row.organization_id,'deposit_return_due',private.notification_locale(pr.locale),'email',v_row.updated_by,
      jsonb_build_object('tenancyId',v_row.tenancy_id,'propertyName',v_row.property_name,'unitCode',v_row.unit_code,
        'householdName',v_row.household_name,'dueOn',v_row.due_on,'stage',v_stage),
      'deposit-deadline:'||v_row.tenancy_id::text||':'||v_row.due_on::text||':'||v_stage
    from public.profiles pr where pr.user_id=v_row.updated_by and pr.status='active'
    on conflict (channel,idempotency_key) do nothing;
    get diagnostics v_inserted = row_count;
    v_count := v_count+v_inserted;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.queue_deposit_deadline_reminders(integer) from public,anon,authenticated;
grant execute on function public.queue_deposit_deadline_reminders(integer) to service_role;

commit;
