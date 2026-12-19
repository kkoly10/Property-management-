begin;

-- Web Push for the installed app. A person turns it on per device; from then on every categorized
-- notification queued for them as email is also queued as a push, and the existing claim applies their
-- per-category push preferences. Nothing is sent through a third-party vendor: the browser's own push
-- service (Google, Mozilla, Apple, Microsoft) delivers it, authenticated with this deployment's VAPID key.
-- See docs/implementation/PIPELINE_MAP.md.

create table private.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The push service URL is a capability: with it and the two keys anyone can wake the device, so it
  -- never leaves the database except to the service-role worker.
  endpoint text not null unique,
  p256dh text not null,
  auth_secret text not null,
  -- The site the device subscribed on (https origin). A push opens a page, and a page on another site
  -- would leave the installed app, so the worker prefers devices on the link's own site.
  origin text not null,
  device_label text,
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failure_count integer not null default 0 check (failure_count>=0),
  revoked_at timestamptz,
  revoke_reason text check (revoke_reason in ('removed','signed_out','gone','failing','replaced','limit'))
);
create index push_subscriptions_user_idx on private.push_subscriptions(user_id) where revoked_at is null;
revoke all on private.push_subscriptions from public,anon,authenticated;

-- Only the browsers' push services. Anything else would let a signed-in person point the worker at an
-- address of their choosing.
create function private.is_push_service_endpoint(p_endpoint text)
returns boolean language sql immutable set search_path = ''
as $$
  select p_endpoint is not null
    and length(p_endpoint) between 20 and 1024
    and p_endpoint !~ '[[:space:][:cntrl:]]'
    and p_endpoint ~ ('^https://('
      || 'fcm\.googleapis\.com'
      || '|updates\.push\.services\.mozilla\.com'
      || '|web\.push\.apple\.com'
      || '|[a-z0-9-]+\.notify\.windows\.com'
      || ')/')
$$;
revoke all on function private.is_push_service_endpoint(text) from public,anon,authenticated,service_role;

create function public.register_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_origin text,
  p_device_label text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_label text := nullif(left(regexp_replace(btrim(coalesce(p_device_label,'')),'[[:cntrl:]]','','g'),80),'');
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_id uuid;
  v_previous_owner uuid;
  v_response jsonb;
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if not private.is_push_service_endpoint(p_endpoint) then
    raise exception using errcode='22023',message='PUSH_ENDPOINT_NOT_ALLOWED';
  end if;
  -- An uncompressed P-256 key is 65 bytes (87 base64url characters); the auth secret is 16 (22).
  if p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}=?$'
     or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{22}(==)?$' then
    raise exception using errcode='22023',message='PUSH_KEYS_INVALID';
  end if;
  if p_origin is null or p_origin !~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$' or length(p_origin)>200 then
    raise exception using errcode='22023',message='PUSH_ORIGIN_INVALID';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'endpoint',p_endpoint,'p256dh',p_p256dh,'auth',p_auth,'origin',p_origin,'deviceLabel',v_label
  )::text,'utf8')),'hex');

  select r.* into v_previous from private.idempotency_records r
  where r.organization_id is null and r.actor_scope='user:'||v_actor::text
    and r.route='RegisterPushSubscription' and r.idempotency_key=trim(p_idempotency_key);
  if found then
    if v_previous.request_hash<>v_request_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    if v_previous.state='completed' then
      return v_previous.response_body||jsonb_build_object('idempotentReplay',true);
    end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at
  ) values (
    null,v_actor,'user:'||v_actor::text,'RegisterPushSubscription',trim(p_idempotency_key),v_request_hash,now()+interval '24 hours'
  );

  -- One browser has one push address. If someone else registered it before (a shared device, signed in
  -- as another person), it now belongs to whoever turned notifications on last.
  select s.id,s.user_id into v_id,v_previous_owner from private.push_subscriptions s
  where s.endpoint=p_endpoint for update;
  if v_id is null then
    v_id := gen_random_uuid();
    insert into private.push_subscriptions(id,user_id,endpoint,p256dh,auth_secret,origin,device_label)
    values (v_id,v_actor,p_endpoint,p_p256dh,p_auth,p_origin,v_label);
  else
    update private.push_subscriptions
    set user_id=v_actor,p256dh=p_p256dh,auth_secret=p_auth,origin=p_origin,device_label=v_label,
        created_at=case when user_id=v_actor and revoked_at is null then created_at else now() end,
        failure_count=0,revoked_at=null,revoke_reason=null
    where id=v_id;
  end if;

  -- At most ten devices per person; the oldest go first.
  update private.push_subscriptions s set revoked_at=now(),revoke_reason='limit'
  where s.user_id=v_actor and s.revoked_at is null and s.id in (
    select x.id from private.push_subscriptions x where x.user_id=v_actor and x.revoked_at is null
    order by x.created_at desc,x.id offset 10
  );

  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data
  ) values (
    null,v_actor,'user','push_subscription.registered','push_subscription',v_id,v_correlation_id,
    case when v_previous_owner is not null and v_previous_owner<>v_actor
      then jsonb_build_object('reassignedFromAnotherAccount',true) else null end,
    jsonb_build_object('origin',p_origin,'deviceLabel',v_label)
  );
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (null,'push_subscription.registered','push_subscription',v_id,v_correlation_id,jsonb_build_object('userId',v_actor));

  v_response := jsonb_build_object(
    'subscriptionId',v_id,
    'activeDevices',(select count(*)::integer from private.push_subscriptions s where s.user_id=v_actor and s.revoked_at is null),
    'correlationId',v_correlation_id,
    'idempotentReplay',false
  );
  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='push_subscription',
      resource_id=v_id,completed_at=now()
  where r.organization_id is null and r.actor_scope='user:'||v_actor::text
    and r.route='RegisterPushSubscription' and r.idempotency_key=trim(p_idempotency_key);
  return v_response;
end;
$$;
revoke all on function public.register_push_subscription(text,text,text,text,text,text) from public,anon;
grant execute on function public.register_push_subscription(text,text,text,text,text,text) to authenticated;

-- Turning notifications off on a device, or signing out of it. Either the push address (the browser
-- knows it) or the subscription id (the sign-out cookie holds it); only ever the caller's own.
create function public.remove_push_subscription(p_endpoint text,p_subscription_id uuid,p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_id uuid;
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_reason is null or p_reason not in ('removed','signed_out') then
    raise exception using errcode='22023',message='PUSH_REMOVAL_REASON_INVALID';
  end if;
  if (p_endpoint is null) = (p_subscription_id is null) then
    raise exception using errcode='22023',message='PUSH_SUBSCRIPTION_REQUIRED';
  end if;
  update private.push_subscriptions s set revoked_at=now(),revoke_reason=p_reason
  where s.user_id=v_actor and s.revoked_at is null
    and (s.endpoint=p_endpoint or s.id=p_subscription_id)
  returning s.id into v_id;
  if v_id is not null then
    insert into audit.audit_events(
      organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data
    ) values (null,v_actor,'user','push_subscription.removed','push_subscription',v_id,gen_random_uuid(),null,
      jsonb_build_object('reason',p_reason));
  end if;
  -- Removing an address that is already gone, or that is not yours, says the same thing.
  return jsonb_build_object(
    'removed',v_id is not null,
    'activeDevices',(select count(*)::integer from private.push_subscriptions s where s.user_id=v_actor and s.revoked_at is null)
  );
end;
$$;
revoke all on function public.remove_push_subscription(text,uuid,text) from public,anon;
grant execute on function public.remove_push_subscription(text,uuid,text) to authenticated;

-- Whether push is on for this person, and on this browser. The browser may still hold a subscription a
-- previous person turned on before signing out; it counts as on only if it is active for the caller.
create function public.get_my_push_devices(p_endpoint text default null)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  return jsonb_build_object(
    'activeDevices',(select count(*)::integer from private.push_subscriptions s
      where s.user_id=(select auth.uid()) and s.revoked_at is null),
    'thisDevice',p_endpoint is not null and exists(select 1 from private.push_subscriptions s
      where s.user_id=(select auth.uid()) and s.revoked_at is null and s.endpoint=p_endpoint)
  );
end;
$$;
revoke all on function public.get_my_push_devices(text) from public,anon;
grant execute on function public.get_my_push_devices(text) to authenticated;

-- Every categorized email to a person who has push on a device is also queued as a push. Access and
-- security mail (no category) never is: those messages carry sign-in links and belong in the inbox.
-- The push copy keeps the email's own idempotency key, so a re-queued email can never push twice,
-- and drops every credential-shaped field so a link token is not stored a second time.
create function private.queue_push_for_email_job()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.channel='email' and new.status='queued' and new.recipient_user_id is not null
     and private.notification_template_category(new.template_code) is not null
     and exists(select 1 from private.push_subscriptions s
       where s.user_id=new.recipient_user_id and s.revoked_at is null) then
    insert into private.notification_jobs(
      organization_id,template_code,locale,channel,recipient_user_id,payload,available_at,idempotency_key
    ) values (
      new.organization_id,new.template_code,new.locale,'push',new.recipient_user_id,
      coalesce((select jsonb_object_agg(e.key,e.value) from jsonb_each(new.payload) e
        where e.key !~* '(token|secret|password|credential|otp|verification|signature)'),'{}'::jsonb),
      new.available_at,new.idempotency_key
    )
    on conflict (channel,idempotency_key) do nothing;
  end if;
  return null;
end;
$$;
revoke all on function private.queue_push_for_email_job() from public,anon,authenticated,service_role;
create trigger notification_jobs_queue_push
  after insert on private.notification_jobs
  for each row execute function private.queue_push_for_email_job();

-- The worker's view: each person's live devices, for the people in one claimed batch.
create function public.list_push_targets(p_user_ids uuid[])
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'subscriptionId',s.id,'userId',s.user_id,'endpoint',s.endpoint,'p256dh',s.p256dh,
    'auth',s.auth_secret,'origin',s.origin
  ) order by s.user_id,s.created_at desc),'[]'::jsonb)
  from private.push_subscriptions s
  where s.user_id = any(coalesce(p_user_ids,'{}'::uuid[])) and s.revoked_at is null
    and private.is_push_service_endpoint(s.endpoint)
    and cardinality(coalesce(p_user_ids,'{}'::uuid[])) <= 200
$$;
revoke all on function public.list_push_targets(uuid[]) from public,anon,authenticated;
grant execute on function public.list_push_targets(uuid[]) to service_role;

-- What the push service said. 404 and 410 mean the browser dropped the subscription; five failures in a
-- row without one success retire it too, so a dead device stops costing a request on every message.
create function public.record_push_result(p_subscription_id uuid,p_outcome text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_outcome is null or p_outcome not in ('delivered','gone','failed') then
    raise exception using errcode='22023',message='PUSH_OUTCOME_INVALID';
  end if;
  update private.push_subscriptions s set
    last_success_at=case when p_outcome='delivered' then now() else s.last_success_at end,
    failure_count=case when p_outcome='delivered' then 0 when p_outcome='failed' then s.failure_count+1 else s.failure_count end,
    revoked_at=case when p_outcome='gone' or (p_outcome='failed' and s.failure_count+1>=5) then now() else s.revoked_at end,
    revoke_reason=case when p_outcome='gone' then 'gone' when p_outcome='failed' and s.failure_count+1>=5 then 'failing'
      else s.revoke_reason end
  where s.id=p_subscription_id and s.revoked_at is null;
end;
$$;
revoke all on function public.record_push_result(uuid,text) from public,anon,authenticated;
grant execute on function public.record_push_result(uuid,text) to service_role;

commit;
