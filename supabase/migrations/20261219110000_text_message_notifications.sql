begin;

-- Text messages. A person adds a mobile number, agrees to the consent wording, and proves the number
-- with a six-digit code; from then on, categories they turn on in the SMS column are also sent as a
-- short text. Crecy embeds no SMS vendor: the worker POSTs to an operator-configured relay
-- (CRECY_SMS_RELAY_URL), exactly as email does, and nothing here names a provider.
-- See docs/implementation/PIPELINE_MAP.md.

alter table public.profiles
  add column if not exists phone_verified_at timestamptz,
  add column if not exists sms_consented_at timestamptz,
  add column if not exists sms_consent_version text,
  add column if not exists sms_opted_out_at timestamptz;

-- US, Canada and Mexico only, the markets Crecy serves. A narrower pattern than E.164 also keeps the
-- code sender from being pointed at premium-rate international numbers.
create function private.is_textable_phone(p_phone text)
returns boolean language sql immutable set search_path = ''
as $$
  select p_phone is not null and (p_phone ~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$' or p_phone ~ '^\+52[1-9][0-9]{9}$')
$$;
revoke all on function private.is_textable_phone(text) from public,anon,authenticated,service_role;

create table private.phone_verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  phone_e164 text not null,
  -- sha256 of id:code. The code itself is never stored.
  code_hash text not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  superseded_at timestamptz,
  created_at timestamptz not null default now()
);
create index phone_verifications_user_idx on private.phone_verifications(user_id,created_at desc);
create index phone_verifications_phone_idx on private.phone_verifications(phone_e164,created_at desc);
revoke all on private.phone_verifications from public,anon,authenticated;

-- Called by the server route only, which mints the code and texts it; a browser able to call this
-- could choose its own code and verify a number it does not hold.
create function public.start_phone_verification(p_user_id uuid,p_phone text,p_code text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
  v_expires timestamptz := now()+interval '10 minutes';
begin
  if p_user_id is null or not exists(select 1 from public.profiles p where p.user_id=p_user_id) then
    raise exception using errcode='P0002',message='PROFILE_NOT_FOUND';
  end if;
  if not private.is_textable_phone(p_phone) then
    raise exception using errcode='22023',message='PHONE_INVALID';
  end if;
  if p_code is null or p_code !~ '^[0-9]{6}$' then
    raise exception using errcode='22023',message='VERIFICATION_CODE_INVALID';
  end if;
  -- Five codes an hour per person and ten a day per number: enough for typos, not for texting a
  -- stranger's phone over and over.
  perform pg_advisory_xact_lock(hashtextextended('phone-verification:'||p_user_id::text,0));
  if (select count(*) from private.phone_verifications v
      where v.user_id=p_user_id and v.created_at>now()-interval '1 hour')>=5
     or (select count(*) from private.phone_verifications v
      where v.phone_e164=p_phone and v.created_at>now()-interval '1 day')>=10 then
    raise exception using errcode='23514',message='PHONE_VERIFICATION_RATE_LIMITED';
  end if;
  update private.phone_verifications v set superseded_at=now()
  where v.user_id=p_user_id and v.consumed_at is null and v.superseded_at is null;
  insert into private.phone_verifications(id,user_id,phone_e164,code_hash,expires_at)
  values (v_id,p_user_id,p_phone,encode(sha256(convert_to(v_id::text||':'||p_code,'UTF8')),'hex'),v_expires);
  return jsonb_build_object('verificationId',v_id,'expiresAt',v_expires);
end;
$$;
revoke all on function public.start_phone_verification(uuid,text,text) from public,anon,authenticated;
grant execute on function public.start_phone_verification(uuid,text,text) to service_role;

-- The person types the code back. A wrong code is an answer, not an error, so the attempt count it
-- spends is kept; five wrong answers lock that code.
create function public.confirm_phone_verification(p_code text,p_consent_version text,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_pending private.phone_verifications%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_code is null or p_code !~ '^[0-9]{6}$' then
    raise exception using errcode='22023',message='VERIFICATION_CODE_INVALID';
  end if;
  if p_consent_version is null or p_consent_version !~ '^sms-consent-[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception using errcode='22023',message='SMS_CONSENT_REQUIRED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object('code',p_code,'consentVersion',p_consent_version)::text,'UTF8')),'hex');
  select r.* into v_previous from private.idempotency_records r
  where r.organization_id is null and r.actor_scope='user:'||v_actor::text
    and r.route='ConfirmPhoneVerification' and r.idempotency_key=trim(p_idempotency_key);
  if found then
    if v_previous.request_hash<>v_request_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    if v_previous.state='completed' then
      return v_previous.response_body||jsonb_build_object('idempotentReplay',true);
    end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select v.* into v_pending from private.phone_verifications v
  where v.user_id=v_actor and v.consumed_at is null and v.superseded_at is null
  order by v.created_at desc limit 1 for update;
  if v_pending.id is null or v_pending.expires_at<=now() then
    raise exception using errcode='P0002',message='PHONE_VERIFICATION_NOT_FOUND';
  end if;
  if v_pending.attempts>=5 then
    raise exception using errcode='23514',message='PHONE_VERIFICATION_LOCKED';
  end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at
  ) values (
    null,v_actor,'user:'||v_actor::text,'ConfirmPhoneVerification',trim(p_idempotency_key),v_request_hash,now()+interval '24 hours'
  );

  if encode(sha256(convert_to(v_pending.id::text||':'||p_code,'UTF8')),'hex')<>v_pending.code_hash then
    update private.phone_verifications v set attempts=v.attempts+1 where v.id=v_pending.id;
    v_response := jsonb_build_object('verified',false,'attemptsLeft',greatest(0,4-v_pending.attempts),
      'correlationId',v_correlation_id,'idempotentReplay',false);
  else
    update private.phone_verifications v set consumed_at=now() where v.id=v_pending.id;
    update public.profiles p set
      primary_phone_e164=v_pending.phone_e164,phone_verified_at=now(),
      sms_consented_at=now(),sms_consent_version=p_consent_version,sms_opted_out_at=null,updated_at=now()
    where p.user_id=v_actor;
    insert into audit.audit_events(
      organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data
    ) values (null,v_actor,'user','profile.phone_verified','profile',v_actor,v_correlation_id,null,
      jsonb_build_object('phoneLast4',right(v_pending.phone_e164,4),'smsConsentVersion',p_consent_version));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (null,'profile.phone_verified','profile',v_actor,v_correlation_id,jsonb_build_object('userId',v_actor));
    v_response := jsonb_build_object('verified',true,'phoneLast4',right(v_pending.phone_e164,4),
      'correlationId',v_correlation_id,'idempotentReplay',false);
  end if;

  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='profile',resource_id=v_actor,completed_at=now()
  where r.organization_id is null and r.actor_scope='user:'||v_actor::text
    and r.route='ConfirmPhoneVerification' and r.idempotency_key=trim(p_idempotency_key);
  return v_response;
end;
$$;
revoke all on function public.confirm_phone_verification(text,text,text) from public,anon;
grant execute on function public.confirm_phone_verification(text,text,text) to authenticated;

-- Removing the number withdraws consent and turns every text channel off, so a number added later
-- starts from nothing switched on.
create function public.remove_my_phone()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_had text;
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  select p.primary_phone_e164 into v_had from public.profiles p where p.user_id=v_actor for update;
  update public.profiles p set primary_phone_e164=null,phone_verified_at=null,sms_consented_at=null,
    sms_consent_version=null,sms_opted_out_at=null,updated_at=now()
  where p.user_id=v_actor;
  update private.phone_verifications v set superseded_at=now()
  where v.user_id=v_actor and v.consumed_at is null and v.superseded_at is null;
  update public.notification_preferences np set enabled=false,updated_at=now()
  where np.user_id=v_actor and np.channel in ('sms','whatsapp') and np.enabled;
  if found then
    update public.profiles p set preferences_version=p.preferences_version+1 where p.user_id=v_actor;
  end if;
  if v_had is not null then
    insert into audit.audit_events(
      organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data
    ) values (null,v_actor,'user','profile.phone_removed','profile',v_actor,gen_random_uuid(),
      jsonb_build_object('phoneLast4',right(v_had,4)),null);
  end if;
  return jsonb_build_object('removed',v_had is not null);
end;
$$;
revoke all on function public.remove_my_phone() from public,anon;
grant execute on function public.remove_my_phone() to authenticated;

create function public.get_my_sms_status()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_pending private.phone_verifications%rowtype;
begin
  if auth.uid() is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  select p.* into v_profile from public.profiles p where p.user_id=(select auth.uid());
  select v.* into v_pending from private.phone_verifications v
  where v.user_id=(select auth.uid()) and v.consumed_at is null and v.superseded_at is null
    and v.expires_at>now() and v.attempts<5
  order by v.created_at desc limit 1;
  return jsonb_build_object(
    'phoneLast4',case when v_profile.phone_verified_at is not null then right(v_profile.primary_phone_e164,4) end,
    'verified',v_profile.phone_verified_at is not null and v_profile.primary_phone_e164 is not null,
    'optedOut',v_profile.sms_opted_out_at is not null,
    'pendingLast4',case when v_pending.id is not null then right(v_pending.phone_e164,4) end
  );
end;
$$;
revoke all on function public.get_my_sms_status() from public,anon;
grant execute on function public.get_my_sms_status() to authenticated;

-- STOP and START, as the relay reports them from the carrier. Every profile on that number follows.
create function public.record_sms_keyword(p_phone text,p_keyword text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_keyword is null or p_keyword not in ('STOP','START') then
    raise exception using errcode='22023',message='SMS_KEYWORD_INVALID';
  end if;
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception using errcode='22023',message='PHONE_INVALID';
  end if;
  update public.profiles p set
    sms_opted_out_at=case when p_keyword='STOP' then now() else null end,updated_at=now()
  where p.primary_phone_e164=p_phone and p.phone_verified_at is not null
    and (p_keyword='STOP') = (p.sms_opted_out_at is null);
  get diagnostics v_count = row_count;
  if v_count>0 then
    insert into audit.audit_events(
      organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data
    ) select null,p.user_id,'system',
        case when p_keyword='STOP' then 'profile.sms_opted_out' else 'profile.sms_opted_in' end,
        'profile',p.user_id,gen_random_uuid(),null,jsonb_build_object('phoneLast4',right(p_phone,4))
      from public.profiles p where p.primary_phone_e164=p_phone and p.phone_verified_at is not null;
  end if;
  return jsonb_build_object('profiles',v_count);
end;
$$;
revoke all on function public.record_sms_keyword(text,text) from public,anon,authenticated;
grant execute on function public.record_sms_keyword(text,text) to service_role;

-- Who may be texted right now: consent is checked again at send time, not only at queue time.
create function private.is_textable_user(p_user_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists(select 1 from public.profiles p where p.user_id=p_user_id
    and p.phone_verified_at is not null and p.sms_consented_at is not null and p.sms_opted_out_at is null
    and private.is_textable_phone(p.primary_phone_e164))
$$;
revoke all on function private.is_textable_user(uuid) from public,anon,authenticated,service_role;

create function public.list_sms_targets(p_user_ids uuid[])
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('userId',p.user_id,'phone',p.primary_phone_e164) order by p.user_id),'[]'::jsonb)
  from public.profiles p
  where p.user_id = any(coalesce(p_user_ids,'{}'::uuid[])) and private.is_textable_user(p.user_id)
    and cardinality(coalesce(p_user_ids,'{}'::uuid[])) <= 200
$$;
revoke all on function public.list_sms_targets(uuid[]) from public,anon,authenticated;
grant execute on function public.list_sms_targets(uuid[]) to service_role;

-- Texts and pushes follow the preferences page exactly: a category goes out on a channel only when the
-- person has that box checked. (Email alone keeps "on unless turned off", as the page shows it.)
create or replace function private.queue_push_for_email_job()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_category text := private.notification_template_category(new.template_code);
  v_payload jsonb;
begin
  if new.channel<>'email' or new.status<>'queued' or new.recipient_user_id is null or v_category is null then
    return null;
  end if;
  v_payload := coalesce((select jsonb_object_agg(e.key,e.value) from jsonb_each(new.payload) e
    where e.key !~* '(token|secret|password|credential|otp|verification|signature)'),'{}'::jsonb);

  if exists(select 1 from private.push_subscriptions s where s.user_id=new.recipient_user_id and s.revoked_at is null)
     and exists(select 1 from public.notification_preferences np where np.user_id=new.recipient_user_id
       and np.channel='push' and np.category=v_category and np.enabled) then
    insert into private.notification_jobs(
      organization_id,template_code,locale,channel,recipient_user_id,payload,available_at,idempotency_key
    ) values (new.organization_id,new.template_code,new.locale,'push',new.recipient_user_id,v_payload,new.available_at,new.idempotency_key)
    on conflict (channel,idempotency_key) do nothing;
  end if;

  if private.is_textable_user(new.recipient_user_id)
     and exists(select 1 from public.notification_preferences np where np.user_id=new.recipient_user_id
       and np.channel='sms' and np.category=v_category and np.enabled) then
    insert into private.notification_jobs(
      organization_id,template_code,locale,channel,recipient_user_id,payload,available_at,idempotency_key
    ) values (new.organization_id,new.template_code,new.locale,'sms',new.recipient_user_id,v_payload,new.available_at,new.idempotency_key)
    on conflict (channel,idempotency_key) do nothing;
  end if;
  return null;
end;
$$;
revoke all on function private.queue_push_for_email_job() from public,anon,authenticated,service_role;

-- Turning push on for a device when every Push box is unchecked means "send me push": check them all.
-- Someone who already chose some categories keeps their choice.
create function private.default_push_categories_on()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.revoked_at is null and not exists(select 1 from public.notification_preferences np
       where np.user_id=new.user_id and np.channel='push' and np.enabled) then
    insert into public.notification_preferences(user_id,category,channel,enabled)
    select new.user_id,c.category,'push',true
    from unnest(array['payments','maintenance','messages','documents','announcements']) c(category)
    on conflict (user_id,category,channel) do update set enabled=true,updated_at=now();
    -- An open preferences page now holds stale boxes; the version bump makes its next save ask for a refresh.
    update public.profiles p set preferences_version=p.preferences_version+1,updated_at=now() where p.user_id=new.user_id;
  end if;
  return null;
end;
$$;
revoke all on function private.default_push_categories_on() from public,anon,authenticated,service_role;
create trigger push_subscriptions_default_categories
  after insert or update of revoked_at,user_id on private.push_subscriptions
  for each row execute function private.default_push_categories_on();

commit;
