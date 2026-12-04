begin;

-- Move-in and deposit commands already lock the parent tenancy before writing
-- their child records. Refresh the locked row so the reservation release sees
-- the same revision boundary at every supported transaction isolation level.
create function private.refresh_scheduled_reservation_revision()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.tenancies t set updated_at=now()
  where t.organization_id=new.organization_id and t.id=new.tenancy_id and t.status='scheduled';
  return new;
end;
$$;
revoke all on function private.refresh_scheduled_reservation_revision() from public,anon,authenticated,service_role;

create trigger refresh_reservation_after_move_in_revision
  after insert or update of version on private.tenancy_move_in
  for each row execute function private.refresh_scheduled_reservation_revision();

create trigger refresh_reservation_after_deposit_entry
  after insert on private.tenancy_deposit_entries
  for each row execute function private.refresh_scheduled_reservation_revision();

-- A validated import can sit ready while the reservation changes. Opening
-- balances share the parent lock and cannot create a new opening position for
-- a released reservation. Existing historical journal corrections are separate.
create function private.guard_tenancy_opening_balance_after_release()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_status public.tenancies.status%type;
begin
  select t.status into v_status from public.tenancies t
  where t.organization_id=new.organization_id and t.id=new.source_id for no key update;
  if v_status='closed' and exists (select 1 from private.tenancy_reservation_releases r
    where r.organization_id=new.organization_id and r.tenancy_id=new.source_id) then
    raise exception using errcode='23514',message='OPENING_BALANCE_RESERVATION_RELEASED';
  end if;
  if v_status='scheduled' then
    update public.tenancies t set updated_at=now() where t.organization_id=new.organization_id and t.id=new.source_id;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_tenancy_opening_balance_after_release() from public,anon,authenticated,service_role;

create trigger guard_tenancy_opening_balance_after_release
  before insert on public.journal_transactions for each row
  when (new.transaction_type='opening_balance' and new.source_type='tenancy' and new.source_id is not null)
  execute function private.guard_tenancy_opening_balance_after_release();

do $$
declare
  definition text:=pg_get_functiondef('public.commit_opening_balance_import(uuid,text)'::regprocedure);
  known_errors constant text:='''VALIDATION_HASH_CONFLICT'',''IMPORT_HAS_ERRORS'',''OPENING_BALANCE_EXISTS''';
begin
  if strpos(definition,known_errors)=0 then raise exception 'OPENING_BALANCE_IMPORT_ERROR_MAP_CHANGED'; end if;
  execute replace(definition,known_errors,known_errors||',''OPENING_BALANCE_RESERVATION_RELEASED''');
end;
$$;

commit;
