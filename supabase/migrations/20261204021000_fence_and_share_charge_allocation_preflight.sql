begin;

alter table public.charges add column allocation_revision bigint not null default 0;

-- The caller authorizes and canonicalizes the request before acquiring these
-- locks. Keep evaluation and posting or reservation in the same transaction.
create function private.lock_charge_allocation_preflight(
  p_organization_id uuid, p_tenancy_id uuid, p_book_id uuid, p_receivable_id uuid,
  p_currency_code character, p_selection jsonb, p_include_deposits boolean
)
returns table(matched_count integer, exceeds_outstanding boolean, exceeds_unreserved boolean)
language plpgsql volatile set search_path = '' as $$
declare
  v_charge_ids uuid[];
begin
  select array_agg(locked.id) into v_charge_ids
  from (
    select c.id from public.charges c
    join jsonb_to_recordset(p_selection) a("chargeId" uuid, "amountMinor" bigint) on a."chargeId"=c.id
    where c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id and c.accounting_book_id=p_book_id
      and c.receivable_account_id=p_receivable_id and c.currency_code=p_currency_code
      and c.status in ('open','partially_paid')
      and (p_include_deposits or lower(c.charge_type) not in ('security_deposit','deposit'))
    order by c.id for update of c
  ) locked;

  -- Read allocations and reservations after acquiring every charge lock.
  return query
  select count(*)::integer,
    coalesce(bool_or(a."amountMinor">c.amount_minor-posted.amount_minor),false),
    coalesce(bool_or(a."amountMinor">c.amount_minor-posted.amount_minor-private.reserved_rent_minor(p_organization_id,c.id)),false)
  from public.charges c
  join jsonb_to_recordset(p_selection) a("chargeId" uuid, "amountMinor" bigint) on a."chargeId"=c.id
  cross join lateral (
    select coalesce(sum(pa.amount_minor),0) as amount_minor from public.payment_allocations pa
    where pa.organization_id=p_organization_id and pa.charge_id=c.id and pa.reversed_at is null
  ) posted
  where c.id=any(v_charge_ids);
end;
$$;
revoke all on function private.lock_charge_allocation_preflight(uuid,uuid,uuid,uuid,character,jsonb,boolean)
  from public,anon,authenticated,service_role;

-- Keep the established RPC identities, grants, request hashes and posting
-- branches. Only the allocation checks and reservation version advance change.
do $$
declare
  v_manual text := pg_get_functiondef(
    'public.record_manual_payment(uuid,uuid,text,bigint,character,timestamptz,text,uuid,jsonb,text,text)'::regprocedure
  );
  v_online text := pg_get_functiondef(
    'public.prepare_resident_payment_session(uuid,bigint,character,jsonb,text,text,text)'::regprocedure
  );
  v_allocation_count text := '  v_allocation_count integer;';
  v_lock text := E'  perform c.id from public.charges c\n  join jsonb_to_recordset(v_canonical_allocations)';
  v_start integer;
  v_end integer;
begin
  v_start:=strpos(v_manual,v_lock);
  v_end:=strpos(v_manual,E'\n  if v_external_reference is not null and exists(');
  if strpos(v_manual,v_allocation_count)=0 or v_start=0 or v_end<=v_start then
    raise exception 'Manual payment allocation preflight could not find its expected command body';
  end if;
  v_manual:=overlay(v_manual placing $manual$  select * into strict v_capacity from private.lock_charge_allocation_preflight(
    p_organization_id,p_tenancy_id,v_book.id,v_receivable.id,p_currency_code,v_canonical_allocations,true
  );
  if v_capacity.matched_count<>v_allocation_count then
    raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE';
  end if;
  if v_capacity.exceeds_outstanding then
    raise exception using errcode='23514',message='CHARGE_OVERALLOCATED';
  end if;
  if v_capacity.exceeds_unreserved then
    raise exception using errcode='23514',message='PAYMENT_RESERVATION_CONFLICT';
  end if;$manual$ from v_start for v_end-v_start);
  execute replace(v_manual,v_allocation_count,v_allocation_count||E'\n  v_capacity record;');

  v_start:=strpos(v_online,v_lock);
  v_end:=strpos(v_online,E'\n  insert into public.payments(');
  if strpos(v_online,v_allocation_count)=0 or v_start=0 or v_end<=v_start then
    raise exception 'Online payment allocation preflight could not find its expected command body';
  end if;
  v_online:=overlay(v_online placing $online$  select * into strict v_capacity from private.lock_charge_allocation_preflight(
    v_tenancy.organization_id,v_tenancy.id,v_book.id,v_tenancy.receivable_account_id,p_currency_code,v_canonical_allocations,false
  );
  if v_capacity.matched_count<>v_allocation_count then
    raise exception using errcode='23514',message='CHARGE_NOT_AVAILABLE';
  end if;
  if v_capacity.exceeds_unreserved then
    raise exception using errcode='23514',message='ALLOCATION_EXCEEDS_AVAILABLE';
  end if;

  -- A provider reservation lives in payment_attempts. Advance the locked
  -- charge row so an older repeatable-read or serializable transaction cannot
  -- acquire the lock and still miss the new reservation in its snapshot.
  update public.charges c set allocation_revision=c.allocation_revision+1
  where c.organization_id=v_tenancy.organization_id and c.tenancy_id=v_tenancy.id
    and c.id in (select a."chargeId" from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid, "amountMinor" bigint));
$online$ from v_start for v_end-v_start);
  execute replace(v_online,v_allocation_count,v_allocation_count||E'\n  v_capacity record;');
end;
$$;

commit;
