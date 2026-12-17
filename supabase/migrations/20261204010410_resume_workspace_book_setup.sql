begin;

create table private.workspace_book_setup (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  schema_version integer not null default 1 check (schema_version=1),
  revision integer not null check (revision>0),
  draft jsonb not null default '{}'::jsonb check (jsonb_typeof(draft)='object'),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  operation_key uuid,
  request_hash text,
  operation_receipt jsonb,
  check (
    (operation_key is null and request_hash is null and operation_receipt is null)
    or (operation_key is not null and request_hash is not null and operation_receipt is not null and draft='{}'::jsonb)
  )
);
alter table private.workspace_book_setup enable row level security;
revoke all on private.workspace_book_setup from public,anon,authenticated,service_role;

create function private.require_workspace_book_setup(p_organization_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.has_unscoped_org_permission(p_organization_id,'organization.manage') or not exists (
    select 1 from public.organizations o where o.id=p_organization_id and o.customer_path='property_manager'
  ) then
    raise exception using errcode='42501',message='WORKSPACE_SETUP_UNAVAILABLE';
  end if;
end;
$$;
revoke all on function private.require_workspace_book_setup(uuid) from public,anon,authenticated,service_role;

create function public.get_workspace_book_setup(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_setup private.workspace_book_setup%rowtype;
begin
  perform private.require_workspace_book_setup(p_organization_id);
  select s.* into v_setup from private.workspace_book_setup s where s.organization_id=p_organization_id;
  return jsonb_build_object(
    'revision',coalesce(v_setup.revision,0),'fields',coalesce(v_setup.draft,'{}'::jsonb),'receipt',v_setup.operation_receipt
  );
end;
$$;
revoke all on function public.get_workspace_book_setup(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_book_setup(uuid) to authenticated;

create function public.save_workspace_book_setup_draft(
  p_organization_id uuid, p_expected_revision integer, p_fields jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_setup private.workspace_book_setup%rowtype;
begin
  perform private.require_workspace_book_setup(p_organization_id);
  if p_expected_revision is null or p_expected_revision<0 or p_fields is null
     or jsonb_typeof(p_fields)<>'object' or octet_length(p_fields::text)>2000 then
    raise exception using errcode='22023',message='INVALID_WORKSPACE_SETUP_DRAFT';
  end if;
  if exists (
    select 1 from jsonb_each(p_fields) as f(key,value)
    where jsonb_typeof(f.value)<>'string'
      or case f.key
        when 'legalName' then length(f.value #>> '{}')>200
        when 'displayName' then length(f.value #>> '{}')>160
        when 'bookName' then length(f.value #>> '{}')>120
        when 'countryCode' then (f.value #>> '{}') not in ('US','CA','MX')
        when 'entityType' then (f.value #>> '{}') not in ('individual','sole_proprietor','company','partnership','trust','other')
        else true
      end
  ) then
    raise exception using errcode='22023',message='INVALID_WORKSPACE_SETUP_DRAFT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('workspace-book-setup:' || p_organization_id::text,0));
  perform private.require_workspace_book_setup(p_organization_id);
  select s.* into v_setup from private.workspace_book_setup s where s.organization_id=p_organization_id;

  if v_setup.operation_receipt is not null or exists (
    select 1 from public.accounting_books b where b.organization_id=p_organization_id and b.status='open'
  ) then raise exception using errcode='55000',message='WORKSPACE_BOOK_ALREADY_SETUP'; end if;
  if p_expected_revision<>coalesce(v_setup.revision,0) then
    raise exception using errcode='40001',message='WORKSPACE_SETUP_REVISION_CHANGED';
  end if;

  insert into private.workspace_book_setup(organization_id,revision,draft,updated_by)
  values (p_organization_id,p_expected_revision+1,p_fields,auth.uid())
  on conflict (organization_id) do update set
    revision=excluded.revision,draft=excluded.draft,updated_by=excluded.updated_by,updated_at=now();

  return jsonb_build_object('revision',p_expected_revision+1);
end;
$$;
revoke all on function public.save_workspace_book_setup_draft(uuid,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.save_workspace_book_setup_draft(uuid,integer,jsonb) to authenticated;

create function public.complete_workspace_book_setup(
  p_organization_id uuid, p_expected_revision integer, p_legal_name text, p_display_name text,
  p_country_code char(2), p_entity_type text, p_currency_code char(3), p_book_name text, p_operation_key uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_setup private.workspace_book_setup%rowtype;
  v_request_hash text;
  v_receipt jsonb;
begin
  perform private.require_workspace_book_setup(p_organization_id);
  if p_expected_revision is null or p_expected_revision<0 or p_operation_key is null then
    raise exception using errcode='22023',message='INVALID_WORKSPACE_SETUP_DRAFT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('workspace-book-setup:' || p_organization_id::text,0));
  perform private.require_workspace_book_setup(p_organization_id);
  select s.* into v_setup from private.workspace_book_setup s where s.organization_id=p_organization_id;
  v_request_hash := encode(sha256(convert_to(jsonb_build_array(
    p_legal_name,p_display_name,p_country_code,p_entity_type,p_currency_code,p_book_name
  )::text,'UTF8')),'hex');

  if v_setup.operation_key=p_operation_key then
    if v_setup.request_hash<>v_request_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return v_setup.operation_receipt;
  end if;
  if v_setup.operation_receipt is not null or exists (
    select 1 from public.accounting_books b where b.organization_id=p_organization_id and b.status='open'
  ) then raise exception using errcode='55000',message='WORKSPACE_BOOK_ALREADY_SETUP'; end if;
  if p_expected_revision<>coalesce(v_setup.revision,0) then
    raise exception using errcode='40001',message='WORKSPACE_SETUP_REVISION_CHANGED';
  end if;

  v_receipt := public.create_operating_entity_and_book(
    p_organization_id,p_legal_name,p_display_name,p_country_code,p_entity_type,p_currency_code,p_book_name,p_operation_key::text
  );
  insert into private.workspace_book_setup(organization_id,revision,updated_by,operation_key,request_hash,operation_receipt)
  values (p_organization_id,p_expected_revision+1,auth.uid(),p_operation_key,v_request_hash,v_receipt)
  on conflict (organization_id) do update set revision=excluded.revision,updated_by=excluded.updated_by,updated_at=now(),
    draft='{}'::jsonb,operation_key=excluded.operation_key,request_hash=excluded.request_hash,operation_receipt=excluded.operation_receipt;
  return v_receipt;
end;
$$;
revoke all on function public.complete_workspace_book_setup(uuid,integer,text,text,char,text,char,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.complete_workspace_book_setup(uuid,integer,text,text,char,text,char,text,uuid) to authenticated;

commit;
