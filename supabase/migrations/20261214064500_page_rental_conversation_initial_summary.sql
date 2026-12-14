begin;

-- Keep the existing first window and give both authorized readers the same total and cursor.
create function private.rental_conversation_initial_page(p_org uuid,p_kind text,p_case_id uuid)
returns jsonb language sql stable set search_path='' as $$
  with page as materialized (
    select private.rental_prospect_message_list(p_org,p_kind,p_case_id) as messages
  ), scope_total as (
    select count(*) as total from private.rental_prospect_messages m
    where m.organization_id=p_org and m.case_kind=p_kind and m.case_id=p_case_id
  )
  select jsonb_build_object(
    'messages',page.messages,
    'total',scope_total.total,
    'nextId',case when scope_total.total>100 then page.messages->0->>'id' end
  )
  from page cross join scope_total
$$;
revoke all on function private.rental_conversation_initial_page(uuid,text,uuid) from public,anon,authenticated,service_role;

-- Replacing these routines in place retains their signatures, owners and grants.
create or replace function public.manage_rental_conversation(p_org uuid,p_kind text,p_id uuid,p_body text default null,p_operation uuid default null)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_case record;
  v_message jsonb;
  v_job uuid;
begin
  perform private.enter_organization_context(p_org);
  select * into v_case from private.rental_prospect_case(p_kind,p_id) c where c.organization_id=p_org;
  if not found or not (private.has_property_access(v_case.property_id,'lease.manage')
    or private.has_property_access(v_case.property_id,'property.manage')) then
    raise exception using errcode='42501',message='RENTAL_CONVERSATION_DENIED';
  end if;
  if p_body is not null then
    perform pg_advisory_xact_lock(hashtextextended('rental-prospect-chat:'||p_kind||':'||p_id::text,0));
    if p_kind='inquiry' then perform 1 from public.rental_inquiries where id=p_id and organization_id=p_org for update;
    else perform 1 from public.rental_tour_requests where id=p_id and organization_id=p_org for update; end if;
    select * into strict v_case from private.rental_prospect_case(p_kind,p_id) c where c.organization_id=p_org;
    if not v_case.can_reply then raise exception using errcode='23514',message='RENTAL_CONVERSATION_CLOSED'; end if;
    v_message:=private.append_rental_prospect_message(p_org,p_kind,p_id,auth.uid()::text,p_body,p_operation);
    if (v_message->>'created')::boolean then
      v_job:=private.queue_rental_conversation_access(p_org,p_kind,p_id,v_case.reference,v_case.email,
        case when p_kind='tour' then 'rental_tour_reply' else 'rental_inquiry_reply' end,
        'rental-prospect-message:'||(v_message->>'id'),null);
    end if;
  end if;
  return jsonb_build_object('reference',v_case.reference,'canReply',v_case.can_reply,'originalQuestion',v_case.original_question,
    'notificationJobId',v_job) || private.rental_conversation_initial_page(p_org,p_kind,p_id);
end;
$$;

create or replace function public.access_rental_conversation(
  p_session text,p_body text default null,p_operation uuid default null,p_expected_reference text default null
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_row private.rental_prospect_access%rowtype;
  v_case record;
  v_message jsonb;
begin
  if p_session is null or p_session !~ '^[a-f0-9]{64}$' then return null; end if;
  select * into v_row from private.rental_prospect_access a
  where a.session_hash=encode(sha256(convert_to(p_session,'UTF8')),'hex') and a.session_expires_at>now();
  if not found then return null; end if;
  if p_body is not null then
    perform pg_advisory_xact_lock(hashtextextended('rental-prospect-chat:'||v_row.case_kind||':'||v_row.case_id::text,0));
    if v_row.case_kind='inquiry' then
      perform 1 from public.rental_inquiries where id=v_row.case_id and organization_id=v_row.organization_id for update;
    else
      perform 1 from public.rental_tour_requests where id=v_row.case_id and organization_id=v_row.organization_id for update;
    end if;
  end if;
  select * into v_case from private.rental_prospect_case(v_row.case_kind,v_row.case_id) c where c.organization_id=v_row.organization_id;
  if not found then return null; end if;
  if p_expected_reference is not null and v_case.reference<>p_expected_reference then return null; end if;
  if p_body is not null then
    if p_expected_reference is null then
      raise exception using errcode='23514',message='RENTAL_CONVERSATION_REFERENCE_REQUIRED';
    end if;
    if not v_case.can_reply then raise exception using errcode='23514',message='RENTAL_CONVERSATION_CLOSED'; end if;
    v_message:=private.append_rental_prospect_message(v_row.organization_id,v_row.case_kind,v_row.case_id,'renter',p_body,p_operation);
    if (v_message->>'created')::boolean then
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
      select v_row.organization_id,case when v_row.case_kind='tour' then 'message_rental_tour_reply' else 'message_rental_inquiry_reply' end,
        o.locale,'email',o.user_id,jsonb_build_object('unitId',v_case.unit_id,
          case when v_row.case_kind='tour' then 'tourReference' else 'inquiryReference' end,v_case.reference),
        'rental-prospect-message:'||(v_message->>'id')
      from private.rental_notification_operator(v_row.organization_id,v_case.property_id,v_case.listing_id) o
      on conflict(channel,idempotency_key) do nothing;
    end if;
  end if;
  return jsonb_build_object('reference',v_case.reference,'canReply',v_case.can_reply,'originalQuestion',v_case.original_question)
    || private.rental_conversation_initial_page(v_row.organization_id,v_row.case_kind,v_row.case_id);
end;
$$;

commit;
