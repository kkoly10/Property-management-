begin;

create unique index portfolio_export_archive_generation_once_idx
  on audit.audit_events(organization_id,resource_id)
  where action_code='portfolio_export.archive_generated';

-- Only the application server records this fact, after verified assembly and
-- the final authorization RPC under the originating AAL2 user session.
create function public.record_portfolio_archive_generation(
  p_organization_id uuid,p_actor_user_id uuid,p_export_id uuid,p_snapshot_sha256 text,
  p_manifest_sha256 text,p_record_count integer,p_original_count integer
) returns boolean
language plpgsql security definer set search_path='' as $$
declare
  v_preparation audit.audit_events%rowtype;
  v_checked_at timestamptz;
  v_receipt jsonb;
  v_existing audit.audit_events%rowtype;
begin
  if p_organization_id is null or p_actor_user_id is null or p_export_id is null
     or coalesce(p_snapshot_sha256,'') !~ '^[0-9a-f]{64}$'
     or coalesce(p_manifest_sha256,'') !~ '^[0-9a-f]{64}$'
     or p_record_count is null or p_record_count not between 0 and 10000
     or p_original_count is null or p_original_count not between 0 and 96 then
    raise exception using errcode='22023',message='PORTFOLIO_EXPORT_GENERATION_INVALID';
  end if;

  select a.* into v_preparation from audit.audit_events a
    where a.organization_id=p_organization_id and a.actor_user_id=p_actor_user_id
      and a.action_code='portfolio_export.snapshot_prepared' and a.resource_type='portfolio_export'
      and a.resource_id=p_export_id and a.correlation_id=p_export_id
      and a.occurred_at>clock_timestamp()-interval '2 minutes'
      and a.after_data->>'snapshotSha256'=p_snapshot_sha256
      and (a.after_data->>'recordCount')::integer=p_record_count
      and jsonb_array_length(a.after_data->'versionIds')=p_original_count;
  if not found then return false; end if;

  -- Staff authority writers share this lock. Recheck membership and expiry
  -- after the wait, and keep the receipt transaction independent of ZIP assembly.
  perform private.lock_authority_write('staff',p_organization_id);
  v_checked_at:=clock_timestamp();
  if v_preparation.occurred_at<=v_checked_at-interval '2 minutes' then return false; end if;
  if not exists (
    select 1 from public.organization_memberships m
    join public.role_definitions r on r.code=m.role_code and r.organization_wide_allowed
    where m.organization_id=p_organization_id and m.user_id=p_actor_user_id
      and m.role_code='org_owner' and m.status='active' and m.starts_at<=v_checked_at
      and (m.ends_at is null or m.ends_at>v_checked_at)
      and not exists (select 1 from public.membership_property_scopes s where s.membership_id=m.id)
  ) then
    raise exception using errcode='42501',message='WORKSPACE_OWNER_REQUIRED';
  end if;
  if p_original_count<>(
    select count(*) from jsonb_array_elements_text(v_preparation.after_data->'versionIds') pinned(version_id)
    join public.document_versions dv on dv.id=pinned.version_id::uuid and dv.organization_id=p_organization_id
    where dv.storage_bucket='private-documents' and dv.upload_status='clean'
  ) then return false; end if;

  v_receipt:=jsonb_build_object('snapshotAuditId',v_preparation.id,'snapshotSha256',p_snapshot_sha256,
    'manifestSha256',p_manifest_sha256,'recordCount',p_record_count,'originalCount',p_original_count);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,
    resource_id,correlation_id,after_data)
  values(p_organization_id,p_actor_user_id,'user','portfolio_export.archive_generated','portfolio_export',
    p_export_id,p_export_id,v_receipt)
  on conflict (organization_id,resource_id) where action_code='portfolio_export.archive_generated' do nothing;
  if found then return true; end if;

  select a.* into strict v_existing from audit.audit_events a
    where a.organization_id=p_organization_id and a.action_code='portfolio_export.archive_generated' and a.resource_id=p_export_id;
  if v_existing.actor_user_id is distinct from p_actor_user_id or v_existing.after_data is distinct from v_receipt then
    raise exception using errcode='23505',message='PORTFOLIO_EXPORT_GENERATION_CONFLICT';
  end if;
  return true;
end;
$$;
revoke all on function public.record_portfolio_archive_generation(uuid,uuid,uuid,text,text,integer,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.record_portfolio_archive_generation(uuid,uuid,uuid,text,text,integer,integer) to service_role;

-- Generation bookkeeping stays outside the bounded business dataset, as the
-- prepared snapshot event already does.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.prepare_portfolio_export(uuid,boolean)'::regprocedure);
  v_before text:=$match$t.action_code<>'portfolio_export.snapshot_prepared'$match$;
  v_after text:=$replace$t.action_code not in ('portfolio_export.snapshot_prepared','portfolio_export.archive_generated')$replace$;
begin
  if length(v_definition)-length(replace(v_definition,v_before,''))<>length(v_before) then
    raise exception 'Portfolio archive generation could not match the snapshot audit-history filter';
  end if;
  execute replace(v_definition,v_before,v_after);
end;
$migration$;

commit;
