begin;

-- Anyone signed in can set the name shown on their own account. Until now a name could only come from the
-- sign-up form, so invited staff were listed by their email address and residents saw no name next to the
-- photo of the person coming to fix something. The name is the person's own: no organization is involved.
create function public.set_my_display_name(
  p_display_name text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_name text;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_before text;
  v_changed boolean;
  v_response jsonb;
begin
  if v_actor_id is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;

  v_name := regexp_replace(btrim(coalesce(p_display_name,'')),'\s+',' ','g');
  if length(v_name) not between 1 and 80 then
    raise exception using errcode='23514',message='DISPLAY_NAME_LENGTH';
  end if;
  -- An address is not a name, and residents must never be shown one.
  if position('@' in v_name)>0 or v_name ~ '[[:cntrl:]]' then
    raise exception using errcode='23514',message='DISPLAY_NAME_INVALID';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object('displayName',v_name)::text,'utf8')),'hex');

  select r.* into v_previous
  from private.idempotency_records r
  where r.organization_id is null
    and r.actor_scope='user:'||v_actor_id::text
    and r.route='SetMyDisplayName'
    and r.idempotency_key=trim(p_idempotency_key);
  if found then
    if v_previous.request_hash<>v_request_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    if v_previous.state='completed' then
      return v_previous.response_body||jsonb_build_object('idempotentReplay',true);
    end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select p.display_name into v_before
  from public.profiles p
  where p.user_id=v_actor_id
  for update;
  if not found then
    raise exception using errcode='P0002',message='PROFILE_NOT_FOUND';
  end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at
  )
  values (
    null,v_actor_id,'user:'||v_actor_id::text,'SetMyDisplayName',
    trim(p_idempotency_key),v_request_hash,now()+interval '24 hours'
  );

  v_changed := v_before is distinct from v_name;
  if v_changed then
    update public.profiles
    set display_name=v_name,updated_at=now()
    where user_id=v_actor_id;

    insert into audit.audit_events(
      organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,
      correlation_id,before_data,after_data
    )
    values (
      null,v_actor_id,'user','profile.display_name_changed','profile',v_actor_id,v_correlation_id,
      jsonb_build_object('displayName',v_before),
      jsonb_build_object('displayName',v_name)
    );

    insert into private.outbox_events(
      organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload
    )
    values (
      null,'profile.display_name_changed','profile',v_actor_id,v_correlation_id,
      jsonb_build_object('userId',v_actor_id)
    );
  end if;

  v_response := jsonb_build_object(
    'userId',v_actor_id,
    'displayName',v_name,
    'publicName',private.staff_public_name(v_name),
    'changed',v_changed,
    'correlationId',v_correlation_id,
    'idempotentReplay',false
  );

  update private.idempotency_records r
  set state='completed',
      response_status=200,
      response_body=v_response,
      resource_type='profile',
      resource_id=v_actor_id,
      completed_at=now()
  where r.organization_id is null
    and r.actor_scope='user:'||v_actor_id::text
    and r.route='SetMyDisplayName'
    and r.idempotency_key=trim(p_idempotency_key);

  return v_response;
end;
$$;
revoke all on function public.set_my_display_name(text,text) from public,anon;
grant execute on function public.set_my_display_name(text,text) to authenticated;

commit;
