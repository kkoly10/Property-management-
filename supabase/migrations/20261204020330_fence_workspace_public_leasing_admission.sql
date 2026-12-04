begin;

-- Use an independent lock row so admissions do not invert the existing
-- organization-then-unit lock order of combined imports.
create table private.workspace_work_admission (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  allows_new_work boolean not null
);
alter table private.workspace_work_admission enable row level security;
revoke all on private.workspace_work_admission from public,anon,authenticated,service_role;

create function private.sync_workspace_work_admission()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  insert into private.workspace_work_admission(organization_id,allows_new_work)
  values(new.id,new.status not in ('closing','closed'))
  on conflict(organization_id) do update set allows_new_work=excluded.allows_new_work;
  return new;
end;
$$;
revoke all on function private.sync_workspace_work_admission() from public,anon,authenticated,service_role;

create trigger sync_workspace_work_admission_insert
  after insert on public.organizations for each row execute function private.sync_workspace_work_admission();
create trigger sync_workspace_work_admission_status
  before update of status on public.organizations for each row
  when ((old.status in ('closing','closed')) is distinct from (new.status in ('closing','closed')))
  execute function private.sync_workspace_work_admission();

insert into private.workspace_work_admission(organization_id,allows_new_work)
select o.id,o.status not in ('closing','closed') from public.organizations o;

-- Admission holds a shared marker lock through its business transaction.
-- A final closure must lock this marker before rereading its blockers.
create function private.lock_workspace_open_for_new_work(p_organization_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare v_allowed boolean;
begin
  select a.allows_new_work into v_allowed from private.workspace_work_admission a
    where a.organization_id=p_organization_id for share;
  return coalesce(v_allowed,false);
end;
$$;
revoke all on function private.lock_workspace_open_for_new_work(uuid) from public,anon,authenticated,service_role;

create or replace function private.workspace_rental_listing_public(p_organization_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from public.organizations o where o.id=p_organization_id
      and o.status not in ('closing','closed')
      and (o.customer_path='self_managing' or (o.customer_path='property_manager' and o.status in ('trial','active')))
  );
$$;

create function private.fence_workspace_listing_publication()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if not private.lock_workspace_open_for_new_work(new.organization_id) then
    raise exception using errcode='23514',message='RENTAL_LISTING_PUBLIC_UNAVAILABLE';
  end if;
  return new;
end;
$$;
revoke all on function private.fence_workspace_listing_publication() from public,anon,authenticated,service_role;

create trigger fence_workspace_listing_publication_insert
  before insert on public.rental_listings for each row when (new.status='published')
  execute function private.fence_workspace_listing_publication();
create trigger fence_workspace_listing_publication_update
  before update of status,visibility,public_id on public.rental_listings for each row
  when (new.status='published' and (
    old.status is distinct from new.status
    or (new.visibility='discoverable' and old.visibility is distinct from new.visibility)
    or old.public_id is distinct from new.public_id
  ))
  execute function private.fence_workspace_listing_publication();

-- Insertion and first verification are separate admission moments. An earlier
-- email cannot admit a new prospect after the workspace has stopped intake.
create function private.fence_workspace_prospect_admission()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if not private.lock_workspace_open_for_new_work(new.organization_id) then
    raise exception using errcode='P0002',message='LISTING_NOT_AVAILABLE';
  end if;
  return new;
end;
$$;
revoke all on function private.fence_workspace_prospect_admission() from public,anon,authenticated,service_role;

create trigger fence_workspace_inquiry_insert before insert on public.rental_inquiries
  for each row execute function private.fence_workspace_prospect_admission();
create trigger fence_workspace_inquiry_verify before update of verified_at on public.rental_inquiries
  for each row when (old.verified_at is null and new.verified_at is not null)
  execute function private.fence_workspace_prospect_admission();

create trigger fence_workspace_tour_insert before insert on public.rental_tour_requests
  for each row execute function private.fence_workspace_prospect_admission();
create trigger fence_workspace_tour_verify before update of verified_at on public.rental_tour_requests
  for each row when (old.verified_at is null and new.verified_at is not null)
  execute function private.fence_workspace_prospect_admission();

create trigger fence_workspace_application_insert before insert on public.rental_applications
  for each row execute function private.fence_workspace_prospect_admission();
create trigger fence_workspace_application_verify before update of verified_at on public.rental_applications
  for each row when (old.verified_at is null and new.verified_at is not null)
  execute function private.fence_workspace_prospect_admission();

commit;
