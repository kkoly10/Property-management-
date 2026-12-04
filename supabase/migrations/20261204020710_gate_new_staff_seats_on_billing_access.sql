begin;

alter function private.enforce_free_staff_capacity() rename to guard_staff_billing_capacity;

create or replace function private.guard_staff_billing_capacity()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_subscription record;
begin
  -- Use the same subscription row as portfolio capacity and plan transitions.
  select s.status,s.trial_ends_at,s.plan_code into v_subscription
  from public.organization_subscriptions s
  where s.organization_id=new.organization_id
  order by (s.status<>'canceled') desc,s.created_at desc,s.id desc limit 1 for update;

  -- The first owner can be created during organization bootstrap before the subscription row.
  if not found then
    return new;
  end if;
  if not private.billing_allows_growth(v_subscription.status,v_subscription.trial_ends_at) then
    raise exception using errcode='23514',message='PLAN_UNAVAILABLE';
  end if;
  if v_subscription.plan_code='free' and exists (
    select 1 from public.organization_memberships m
    where m.organization_id=new.organization_id and m.id<>new.id
      and m.status in ('invited','active','suspended') and (m.ends_at is null or m.ends_at>statement_timestamp())
  ) then raise exception using errcode='23514',message='PLAN_LIMIT_EXCEEDED'; end if;
  return new;
end;
$$;

alter trigger staff_free_capacity_insert on public.organization_memberships rename to staff_billing_capacity_insert;
alter trigger staff_free_capacity_update on public.organization_memberships rename to staff_billing_capacity_update;

commit;
