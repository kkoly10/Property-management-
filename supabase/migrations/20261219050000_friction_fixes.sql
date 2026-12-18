begin;

-- Friction fixes found in the end-to-end runs for homeowners, small landlords and property managers.
--
-- 1. Messages name the landlord or company (organizations.display_name) instead of "Property management",
--    and a renter invited before move-in can message the team as soon as they accept.
-- 2. A check or cash payment can be recorded before charges exist, or for more than what is open: the part
--    not applied to a charge is held as the renter's credit in unapplied cash (2010), exactly like the
--    remainder of an online payment, and is applied or reversed with the same command.
-- 3. A manager can enter the actual cost when closing a completed work order that has none.
-- 4. An owner's "approval requested" email that has not gone out yet is canceled once the owner answers.

-- 1. Messaging ------------------------------------------------------------------------------------------

create or replace function public.get_conversation_workspace()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'items',coalesce(jsonb_agg(jsonb_build_object(
      'conversationId',c.id,
      'conversationType',c.conversation_type,
      'subject',coalesce(c.subject,'Conversation'),
      'status',c.status,
      'version',c.version,
      'propertyId',c.property_id,
      'propertyName',p.name,
      'tenancyId',c.tenancy_id,
      'ownerEntityId',c.owner_entity_id,
      'audienceLabel',case
        when private.is_conversation_operator(c.id) then
          case
            when c.conversation_type='operator_resident' then coalesce(h.display_name,'Resident household')
            when c.conversation_type='operator_owner' then coalesce(oe.display_name,'Owner')
            else 'Support participant'
          end
        else coalesce(o.display_name,'Property management')
      end,
      'latestMessage',case when latest.id is null then null else jsonb_build_object(
        'messageId',latest.id,
        'senderType',latest.sender_type,
        'bodyText',latest.body_text,
        'sentAt',latest.sent_at,
        'isMine',latest.sender_user_id=(select auth.uid())
      ) end,
      'updatedAt',c.updated_at
    ) order by c.updated_at desc,c.id),'[]'::jsonb)
  )
  from public.conversations c
  left join public.properties p
    on p.organization_id=c.organization_id
   and p.id=c.property_id
  left join public.tenancies t
    on t.organization_id=c.organization_id
   and t.id=c.tenancy_id
  left join public.households h
    on h.organization_id=t.organization_id
   and h.id=t.household_id
  left join public.owner_entities oe
    on oe.organization_id=c.organization_id
   and oe.id=c.owner_entity_id
  join public.organizations o
    on o.id=c.organization_id
  left join lateral (
    select m.id,m.sender_user_id,m.sender_type,m.body_text,m.sent_at
    from public.messages m
    where m.organization_id=c.organization_id
      and m.conversation_id=c.id
      and m.status='sent'
    order by m.sent_at desc,m.id desc
    limit 1
  ) latest on true
  where (select auth.uid()) is not null
    and private.can_access_conversation(c.id)
    and c.status<>'archived';
$$;

create or replace function public.get_conversation_detail(
  p_conversation_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_conversation public.conversations%rowtype;
  v_property_name text;
  v_audience_label text;
  v_messages jsonb;
  v_organization_name text;
begin
  if (select auth.uid()) is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  select * into v_conversation
  from public.conversations c
  where c.id=p_conversation_id
    and private.can_access_conversation(c.id)
    and c.status<>'archived';
  if not found then
    raise exception using errcode='P0002',message='CONVERSATION_NOT_FOUND';
  end if;
  select o.display_name into v_organization_name
  from public.organizations o
  where o.id=v_conversation.organization_id;
  select p.name into v_property_name
  from public.properties p
  where p.id=v_conversation.property_id
    and p.organization_id=v_conversation.organization_id;
  if private.is_conversation_operator(v_conversation.id) then
    if v_conversation.conversation_type='operator_resident' then
      select h.display_name into v_audience_label
      from public.tenancies t
      join public.households h
        on h.organization_id=t.organization_id
       and h.id=t.household_id
      where t.id=v_conversation.tenancy_id
        and t.organization_id=v_conversation.organization_id;
    elsif v_conversation.conversation_type='operator_owner' then
      select oe.display_name into v_audience_label
      from public.owner_entities oe
      where oe.id=v_conversation.owner_entity_id
        and oe.organization_id=v_conversation.organization_id;
    else
      v_audience_label := 'Support participant';
    end if;
  else
    v_audience_label := coalesce(v_organization_name,'Property management');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'messageId',m.id,
    'senderType',m.sender_type,
    'senderLabel',case
      when m.sender_user_id=(select auth.uid()) then 'You'
      when m.sender_type='member' then coalesce(v_organization_name,'Property management')
      when m.sender_type='resident' then 'Resident'
      when m.sender_type='owner' then 'Owner'
      else 'System'
    end,
    'bodyText',case when m.status='sent' then m.body_text else 'Message unavailable' end,
    'status',m.status,
    'sentAt',m.sent_at,
    'isMine',m.sender_user_id=(select auth.uid())
  ) order by m.sent_at,m.id),'[]'::jsonb)
  into v_messages
  from public.messages m
  where m.organization_id=v_conversation.organization_id
    and m.conversation_id=v_conversation.id;

  return jsonb_build_object(
    'conversationId',v_conversation.id,
    'conversationType',v_conversation.conversation_type,
    'subject',coalesce(v_conversation.subject,'Conversation'),
    'status',v_conversation.status,
    'version',v_conversation.version,
    'propertyId',v_conversation.property_id,
    'propertyName',v_property_name,
    'tenancyId',v_conversation.tenancy_id,
    'ownerEntityId',v_conversation.owner_entity_id,
    'audienceLabel',coalesce(v_audience_label,'Conversation participant'),
    'messages',v_messages,
    'updatedAt',v_conversation.updated_at
  );
end;
$$;

create or replace function public.get_relationship_conversation_workspace()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'items',coalesce(jsonb_agg(jsonb_build_object(
      'conversationId',c.id,
      'conversationType',c.conversation_type,
      'subject',coalesce(c.subject,'Conversation'),
      'status',c.status,
      'version',c.version,
      'propertyId',c.property_id,
      'propertyName',p.name,
      'tenancyId',c.tenancy_id,
      'ownerEntityId',c.owner_entity_id,
      'audienceLabel',case
        when private.is_conversation_operator(c.id) then
          case
            when c.conversation_type='operator_resident' then coalesce(h.display_name,'Resident household')
            when c.conversation_type='operator_owner' then coalesce(oe.display_name,'Owner')
            else 'Support participant'
          end
        else coalesce(o.display_name,'Property management')
      end,
      'latestMessage',case when latest.id is null then null else jsonb_build_object(
        'messageId',latest.id,
        'senderType',latest.sender_type,
        'bodyText',latest.body_text,
        'sentAt',latest.sent_at,
        'isMine',latest.sender_user_id=(select auth.uid())
      ) end,
      'updatedAt',c.updated_at
    ) order by c.updated_at desc,c.id),'[]'::jsonb)
  )
  from public.conversations c
  left join public.properties p
    on p.organization_id=c.organization_id
   and p.id=c.property_id
  left join public.tenancies t
    on t.organization_id=c.organization_id
   and t.id=c.tenancy_id
  left join public.households h
    on h.organization_id=t.organization_id
   and h.id=t.household_id
  left join public.owner_entities oe
    on oe.organization_id=c.organization_id
   and oe.id=c.owner_entity_id
  join public.organizations o
    on o.id=c.organization_id
  left join lateral (
    select m.id,m.sender_user_id,m.sender_type,m.body_text,m.sent_at
    from public.messages m
    where m.organization_id=c.organization_id
      and m.conversation_id=c.id
      and m.status='sent'
    order by m.sent_at desc,m.id desc
    limit 1
  ) latest on true
  where (select auth.uid()) is not null
    and private.is_conversation_participant(c.id)
    and c.status<>'archived';
$$;

-- A renter on a lease that has not started yet is still that household's renter: let them in.
create or replace function private.validate_conversation_participant()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conversation public.conversations%rowtype;
begin
  select * into v_conversation
  from public.conversations c
  where c.id=new.conversation_id
    and c.organization_id=new.organization_id;
  if not found then
    raise exception using errcode='23503',message='CONVERSATION_PARTICIPANT_CONTEXT_NOT_FOUND';
  end if;

  if new.participant_type='organization_member' and not exists (
    select 1
    from public.organization_memberships m
    where m.id=new.participant_id
      and m.organization_id=new.organization_id
      and m.user_id=new.user_id
  ) then
    raise exception using errcode='23514',message='INVALID_ORGANIZATION_PARTICIPANT';
  elsif new.participant_type='resident_person' and (
    v_conversation.conversation_type<>'operator_resident'
    or not exists (
      select 1
      from public.user_relationships ur
      join public.tenancies t
        on t.id=v_conversation.tenancy_id
       and t.organization_id=ur.organization_id
      join public.household_members hm
        on hm.organization_id=t.organization_id
       and hm.household_id=t.household_id
       and hm.person_id=ur.relationship_id
      where ur.user_id=new.user_id
        and ur.organization_id=new.organization_id
        and ur.relationship_type='resident_person'
        and ur.relationship_id=new.participant_id
        and ur.status='active'
        and (hm.starts_on<=current_date or (t.status='scheduled' and hm.starts_on<=t.possession_start))
        and (hm.ends_on is null or hm.ends_on>=current_date)
    )
  ) then
    raise exception using errcode='23514',message='INVALID_RESIDENT_PARTICIPANT';
  elsif new.participant_type='owner_entity' and (
    v_conversation.conversation_type<>'operator_owner'
    or v_conversation.owner_entity_id<>new.participant_id
    or not exists (
      select 1
      from public.user_relationships ur
      where ur.user_id=new.user_id
        and ur.organization_id=new.organization_id
        and ur.relationship_type='owner_entity'
        and ur.relationship_id=new.participant_id
        and ur.status='active'
    )
  ) then
    raise exception using errcode='23514',message='INVALID_OWNER_PARTICIPANT';
  elsif new.participant_type='system' then
    raise exception using errcode='23514',message='SYSTEM_PARTICIPANT_UNSUPPORTED';
  end if;
  return new;
end;
$$;

create or replace function private.sync_relationship_conversation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_context record;
  v_conversation_id uuid;
begin
  if new.relationship_type='resident_person' then
    if new.status='active' then
      for v_context in
        select t.organization_id,t.id as tenancy_id,t.property_id
        from public.tenancies t
        join public.household_members hm
          on hm.organization_id=t.organization_id
         and hm.household_id=t.household_id
        where t.organization_id=new.organization_id
          and hm.person_id=new.relationship_id
          and (hm.starts_on<=current_date or (t.status='scheduled' and hm.starts_on<=t.possession_start))
          and (hm.ends_on is null or hm.ends_on>=current_date)
          and t.status in ('scheduled','active','notice_given','move_out_in_progress')
      loop
        insert into public.conversations(
          organization_id,property_id,tenancy_id,subject,conversation_type
        ) values (
          v_context.organization_id,v_context.property_id,v_context.tenancy_id,
          'Resident support','operator_resident'
        )
        on conflict (
          organization_id,tenancy_id,conversation_type
        ) where conversation_type='operator_resident'
        do nothing;
        select c.id into v_conversation_id
        from public.conversations c
        where c.organization_id=v_context.organization_id
          and c.tenancy_id=v_context.tenancy_id
          and c.conversation_type='operator_resident';
        insert into public.conversation_participants(
          conversation_id,organization_id,participant_type,participant_id,user_id
        ) values (
          v_conversation_id,new.organization_id,'resident_person',
          new.relationship_id,new.user_id
        )
        on conflict (conversation_id,user_id)
        do update set left_at=null;
      end loop;
    else
      update public.conversation_participants cp
      set left_at=coalesce(cp.left_at,now())
      where cp.organization_id=new.organization_id
        and cp.participant_type='resident_person'
        and cp.participant_id=new.relationship_id
        and cp.user_id=new.user_id;
    end if;
  elsif new.relationship_type='owner_entity' then
    if new.status='active' then
      for v_context in
        select oi.organization_id,oi.owner_entity_id,oi.property_id
        from public.ownership_interests oi
        where oi.organization_id=new.organization_id
          and oi.owner_entity_id=new.relationship_id
          and oi.effective_from<=current_date
          and (oi.effective_to is null or oi.effective_to>=current_date)
      loop
        insert into public.conversations(
          organization_id,property_id,owner_entity_id,subject,conversation_type
        ) values (
          v_context.organization_id,v_context.property_id,v_context.owner_entity_id,
          'Owner support','operator_owner'
        )
        on conflict (
          organization_id,owner_entity_id,property_id,conversation_type
        ) where conversation_type='operator_owner'
        do nothing;
        select c.id into v_conversation_id
        from public.conversations c
        where c.organization_id=v_context.organization_id
          and c.owner_entity_id=v_context.owner_entity_id
          and c.property_id=v_context.property_id
          and c.conversation_type='operator_owner';
        insert into public.conversation_participants(
          conversation_id,organization_id,participant_type,participant_id,user_id
        ) values (
          v_conversation_id,new.organization_id,'owner_entity',
          new.relationship_id,new.user_id
        )
        on conflict (conversation_id,user_id)
        do update set left_at=null;
      end loop;
    else
      update public.conversation_participants cp
      set left_at=coalesce(cp.left_at,now())
      where cp.organization_id=new.organization_id
        and cp.participant_type='owner_entity'
        and cp.participant_id=new.relationship_id
        and cp.user_id=new.user_id;
    end if;
  end if;
  return new;
end;
$$;

-- Renters who accepted an invitation before move-in got no conversation: open theirs now.
insert into public.conversations(organization_id,property_id,tenancy_id,subject,conversation_type)
select distinct t.organization_id,t.property_id,t.id,'Resident support','operator_resident'
from public.user_relationships ur
join public.household_members hm on hm.organization_id=ur.organization_id and hm.person_id=ur.relationship_id
join public.tenancies t on t.organization_id=hm.organization_id and t.household_id=hm.household_id
where ur.relationship_type='resident_person' and ur.status='active' and t.status='scheduled'
  and hm.starts_on<=t.possession_start and (hm.ends_on is null or hm.ends_on>=current_date)
on conflict (organization_id,tenancy_id,conversation_type) where conversation_type='operator_resident' do nothing;

insert into public.conversation_participants(conversation_id,organization_id,participant_type,participant_id,user_id)
select distinct c.id,ur.organization_id,'resident_person',ur.relationship_id,ur.user_id
from public.user_relationships ur
join public.household_members hm on hm.organization_id=ur.organization_id and hm.person_id=ur.relationship_id
join public.tenancies t on t.organization_id=hm.organization_id and t.household_id=hm.household_id
join public.conversations c on c.organization_id=t.organization_id and c.tenancy_id=t.id
  and c.conversation_type='operator_resident'
where ur.relationship_type='resident_person' and ur.status='active' and t.status='scheduled'
  and hm.starts_on<=t.possession_start and (hm.ends_on is null or hm.ends_on>=current_date)
on conflict (conversation_id,user_id) do nothing;

-- 2. Manual payments hold what is not applied as credit ---------------------------------------------------

create or replace function public.record_manual_payment(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_source text,
  p_amount_minor bigint,
  p_currency_code char(3),
  p_received_at timestamptz,
  p_reason text,
  p_evidence_document_id uuid,
  p_allocations jsonb,
  p_external_reference text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_book public.accounting_books%rowtype;
  v_receivable public.receivable_accounts%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_canonical_allocations jsonb;
  v_request_hash text;
  v_evidence_threshold bigint;
  v_external_reference text := nullif(trim(coalesce(p_external_reference,'')),'');
  v_payment_id uuid := gen_random_uuid();
  v_receipt_document_id uuid := gen_random_uuid();
  v_journal_transaction_id uuid := gen_random_uuid();
  v_cash_account_id uuid;
  v_ar_account_id uuid;
  v_cash_account_code text;
  v_cash_account_name text;
  v_public_reference text;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
  v_allocation record;
  v_allocation_count integer;
  v_allocation_sum bigint;
  v_unapplied_minor bigint;
  v_unapplied_account_id uuid;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_source not in ('cash','external_bank_transfer','check','other_manual') then
    raise exception using errcode='23514',message='INVALID_PAYMENT_SOURCE';
  end if;
  if p_amount_minor is null or p_amount_minor not between 1 and 9007199254740991 then
    raise exception using errcode='22003',message='INVALID_PAYMENT_AMOUNT';
  end if;
  if p_currency_code not in ('USD','CAD','MXN') then raise exception using errcode='23514',message='INVALID_CURRENCY'; end if;
  if p_received_at is null or p_received_at>now()+interval '5 minutes' then raise exception using errcode='22007',message='INVALID_RECEIVED_AT'; end if;
  if length(trim(coalesce(p_reason,''))) not between 3 and 1000 then raise exception using errcode='23514',message='PAYMENT_REASON_REQUIRED'; end if;
  if v_external_reference is not null and length(v_external_reference)>160 then raise exception using errcode='22001',message='EXTERNAL_REFERENCE_TOO_LONG'; end if;
  if jsonb_typeof(p_allocations)<>'array' or jsonb_array_length(p_allocations) not between 0 and 100 then
    raise exception using errcode='23514',message='INVALID_ALLOCATIONS';
  end if;
  if exists(
    select 1 from jsonb_array_elements(p_allocations) a
    where jsonb_typeof(a)<>'object' or coalesce(a->>'chargeId','')=''
      or coalesce(a->>'amountMinor','') !~ '^[1-9][0-9]*$'
      or (a->>'amountMinor')::numeric>9007199254740991
  ) then raise exception using errcode='23514',message='INVALID_ALLOCATIONS'; end if;
  begin
    select jsonb_agg(jsonb_build_object('chargeId',x.charge_id,'amountMinor',x.amount_minor) order by x.charge_id),count(*),sum(x.amount_minor)
      into v_canonical_allocations,v_allocation_count,v_allocation_sum
    from (
      select (a->>'chargeId')::uuid as charge_id,(a->>'amountMinor')::bigint as amount_minor
      from jsonb_array_elements(p_allocations) a
    ) x;
  exception when invalid_text_representation then
    raise exception using errcode='22P02',message='INVALID_ALLOCATION_CHARGE_ID';
  end;
  if (select count(distinct (a->>'chargeId')::uuid) from jsonb_array_elements(p_allocations) a)<>v_allocation_count then
    raise exception using errcode='23505',message='DUPLICATE_ALLOCATION_CHARGE';
  end if;
  -- Money not applied to a charge today (a prepayment, or more than is open) is held as the renter's credit
  -- in unapplied cash until the landlord applies it, the way the remainder of an online payment is held.
  v_canonical_allocations := coalesce(v_canonical_allocations,'[]'::jsonb);
  v_allocation_sum := coalesce(v_allocation_sum,0);
  if v_allocation_sum>p_amount_minor then raise exception using errcode='23514',message='ALLOCATION_TOTAL_EXCEEDS_PAYMENT'; end if;
  v_unapplied_minor := p_amount_minor-v_allocation_sum;

  select t.* into v_tenancy from public.tenancies t
  where t.id=p_tenancy_id and t.organization_id=p_organization_id
    and t.status in ('scheduled','active','notice_given','move_out_in_progress','closed');
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  select p.* into v_property from public.properties p where p.id=v_tenancy.property_id and p.organization_id=p_organization_id;
  select r.* into v_receivable from public.receivable_accounts r
  where r.id=v_tenancy.receivable_account_id and r.organization_id=p_organization_id and r.status='active';
  if not found then raise exception using errcode='23514',message='RECEIVABLE_ACCOUNT_NOT_ACTIVE'; end if;
  select b.* into v_book from public.accounting_books b
  where b.id=v_receivable.accounting_book_id and b.organization_id=p_organization_id and b.status='open';
  if not found then raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN'; end if;
  if p_currency_code<>v_book.functional_currency_code or p_currency_code<>v_receivable.currency_code then
    raise exception using errcode='23514',message='PAYMENT_CURRENCY_MISMATCH';
  end if;

  select case
    when coalesce(o.settings->>'manual_payment_evidence_threshold_minor','')~'^[0-9]+$'
      then (o.settings->>'manual_payment_evidence_threshold_minor')::bigint
    else 0 end
  into v_evidence_threshold from public.organizations o where o.id=p_organization_id;
  if p_amount_minor>v_evidence_threshold and p_evidence_document_id is null then
    raise exception using errcode='23514',message='PAYMENT_EVIDENCE_REQUIRED';
  end if;
  if p_evidence_document_id is not null and not exists(
    select 1 from public.documents d
    where d.id=p_evidence_document_id and d.organization_id=p_organization_id and d.status='active'
      and (d.property_id is null or d.property_id=v_property.id)
      and (d.unit_id is null or d.unit_id=v_tenancy.unit_id)
      and (d.tenancy_id is null or d.tenancy_id=v_tenancy.id)
      and exists(select 1 from public.document_versions dv where dv.document_id=d.id and dv.organization_id=d.organization_id and dv.upload_status='clean')
  ) then raise exception using errcode='23514',message='PAYMENT_EVIDENCE_NOT_READY'; end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'tenancyId',p_tenancy_id,'source',p_source,'amountMinor',p_amount_minor,
    'currencyCode',p_currency_code,'receivedAt',p_received_at,'reason',trim(p_reason),'evidenceDocumentId',p_evidence_document_id,
    'allocations',v_canonical_allocations,'externalReference',v_external_reference
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',p_organization_id,v_actor_id,'RecordManualPayment',p_idempotency_key
  ),0));
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='RecordManualPayment' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  perform c.id from public.charges c
  join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
  order by c.id for update;
  if (
    select count(*) from public.charges c
    join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
    where c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id and c.accounting_book_id=v_book.id
      and c.receivable_account_id=v_receivable.id and c.currency_code=p_currency_code and c.status in ('open','partially_paid')
  )<>v_allocation_count then raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE'; end if;
  if exists(
    select 1 from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
    join public.charges c on c.id=a."chargeId"
    left join lateral (
      select coalesce(sum(pa.amount_minor),0) as allocated_minor from public.payment_allocations pa
      where pa.charge_id=c.id and pa.reversed_at is null
    ) totals on true
    where a."amountMinor">c.amount_minor-totals.allocated_minor
  ) then raise exception using errcode='23514',message='CHARGE_OVERALLOCATED'; end if;
  if exists(
    select 1 from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
    join public.charges c on c.id=a."chargeId"
    left join lateral (
      select coalesce(sum(pa.amount_minor),0) as allocated_minor from public.payment_allocations pa
      where pa.charge_id=c.id and pa.reversed_at is null
    ) totals on true
    where a."amountMinor">c.amount_minor-totals.allocated_minor-private.reserved_rent_minor(p_organization_id,c.id)
  ) then raise exception using errcode='23514',message='PAYMENT_RESERVATION_CONFLICT'; end if;
  if v_external_reference is not null and exists(
    select 1 from public.payments p where p.organization_id=p_organization_id and p.payment_source=p_source
      and lower(p.manual_external_reference)=lower(v_external_reference)
  ) then raise exception using errcode='23505',message='DUPLICATE_EXTERNAL_REFERENCE'; end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'RecordManualPayment',p_idempotency_key,v_request_hash,now()+interval '24 hours');
  v_public_reference := 'PAY-'||upper(substr(replace(v_payment_id::text,'-',''),1,12));
  insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,source,status,operator_supplied_unverified,created_by)
  values (v_receipt_document_id,p_organization_id,v_property.id,v_tenancy.unit_id,v_tenancy.id,'payment_receipt','Receipt '||v_public_reference,'system_generated','active',false,v_actor_id);

  v_cash_account_code := case p_source when 'cash' then '1000' when 'check' then '1010' when 'external_bank_transfer' then '1020' else '1090' end;
  v_cash_account_name := case p_source when 'cash' then 'Cash on hand' when 'check' then 'Undeposited checks' when 'external_bank_transfer' then 'Bank transfer clearing' else 'Manual payment clearing' end;
  insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
  values (p_organization_id,v_book.id,v_cash_account_code,v_cash_account_name,'asset','debit')
  on conflict (accounting_book_id,account_code) do nothing;
  select a.id into v_cash_account_id from public.ledger_accounts a
  where a.accounting_book_id=v_book.id and a.account_code=v_cash_account_code and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail=v_cash_account_code; end if;
  -- A payment received before the first charge reaches a book that has no receivable account yet.
  insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
  values (p_organization_id,v_book.id,'1100','Accounts receivable','asset','debit')
  on conflict (accounting_book_id,account_code) do nothing;
  select a.id into v_ar_account_id from public.ledger_accounts a
  where a.accounting_book_id=v_book.id and a.account_code='1100' and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;

  -- The journal names the payment whose credit it holds and the payment names its journal: write both in one
  -- statement so each reference is checked once both rows exist.
  with posted_journal as (
    insert into public.journal_transactions(
      id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,idempotency_key,
      currency_code,correlation_id,created_by,metadata,unapplied_payment_id
    ) values (
      v_journal_transaction_id,p_organization_id,v_book.operating_entity_id,v_book.id,'manual_payment',
      (p_received_at at time zone v_property.time_zone)::date,'payment',v_payment_id,'manual-payment:'||p_idempotency_key,
      p_currency_code,v_correlation_id,v_actor_id,jsonb_build_object('source',p_source,'externalReference',v_external_reference,'evidenceDocumentId',p_evidence_document_id)
        ||case when v_unapplied_minor>0 then jsonb_build_object('appliedMinor',v_allocation_sum,'unappliedMinor',v_unapplied_minor) else '{}'::jsonb end,
      case when v_unapplied_minor>0 then v_payment_id end
    ) returning id
  )
  insert into public.payments(
    id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,tenancy_id,public_reference,payment_source,
    amount_minor,currency_code,status,reconciliation_status,received_at,journal_transaction_id,manual_reason,manual_evidence_document_id,
    manual_external_reference,receipt_document_id,created_by
  ) select
    v_payment_id,p_organization_id,v_book.operating_entity_id,v_book.id,v_receivable.id,v_tenancy.id,v_public_reference,p_source,
    p_amount_minor,p_currency_code,'succeeded','unreconciled',p_received_at,posted_journal.id,trim(p_reason),p_evidence_document_id,
    v_external_reference,v_receipt_document_id,v_actor_id
  from posted_journal;
  insert into public.journal_entries(
    journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
  ) values (
    v_journal_transaction_id,p_organization_id,v_book.id,v_cash_account_id,p_amount_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,'Manual payment received'
  );
  if v_allocation_sum>0 then
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_journal_transaction_id,p_organization_id,v_book.id,v_ar_account_id,v_allocation_sum,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,'Resident receivable payment'
    );
  end if;
  if v_unapplied_minor>0 then
    v_unapplied_account_id := private.unapplied_cash_account_id(p_organization_id,v_book.id);
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_journal_transaction_id,p_organization_id,v_book.id,v_unapplied_account_id,v_unapplied_minor,v_property.id,v_tenancy.unit_id,v_tenancy.id,v_receivable.id,'Resident credit held'
    );
  end if;
  for v_allocation in
    select a."chargeId" as charge_id,a."amountMinor" as amount_minor
    from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
    order by a."chargeId"
  loop
    insert into public.payment_allocations(organization_id,payment_id,charge_id,amount_minor,allocated_by)
    values (p_organization_id,v_payment_id,v_allocation.charge_id,v_allocation.amount_minor,v_actor_id);
  end loop;
  update public.charges c set status=case
    when totals.allocated_minor=c.amount_minor then 'paid'::public.charge_status
    else 'partially_paid'::public.charge_status end
  from (
    select pa.charge_id,sum(pa.amount_minor) as allocated_minor
    from public.payment_allocations pa where pa.reversed_at is null and pa.charge_id in (
      select a."chargeId" from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
    ) group by pa.charge_id
  ) totals where c.id=totals.charge_id;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,after_data) values
    (p_organization_id,v_actor_id,'user','manual_payment.recorded','payment',v_payment_id,v_correlation_id,trim(p_reason),jsonb_build_object('publicReference',v_public_reference,'source',p_source,'amountMinor',p_amount_minor,'currencyCode',p_currency_code,'reconciliationStatus','unreconciled','unappliedMinor',v_unapplied_minor)),
    (p_organization_id,v_actor_id,'user','payment.allocated','payment',v_payment_id,v_correlation_id,trim(p_reason),jsonb_build_object('allocations',v_canonical_allocations)),
    (p_organization_id,v_actor_id,'user','receipt.generated','document',v_receipt_document_id,v_correlation_id,null,jsonb_build_object('paymentId',v_payment_id,'documentId',v_receipt_document_id));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload) values
    (p_organization_id,'manual_payment.recorded','payment',v_payment_id,v_correlation_id,jsonb_build_object('paymentId',v_payment_id,'publicReference',v_public_reference,'amountMinor',p_amount_minor,'currencyCode',p_currency_code,'unappliedMinor',v_unapplied_minor)),
    (p_organization_id,'payment.allocated','payment',v_payment_id,v_correlation_id,jsonb_build_object('paymentId',v_payment_id,'allocations',v_canonical_allocations)),
    (p_organization_id,'receipt.generated','document',v_receipt_document_id,v_correlation_id,jsonb_build_object('paymentId',v_payment_id,'documentId',v_receipt_document_id)),
    (p_organization_id,'reconciliation_exception.created','payment',v_payment_id,v_correlation_id,jsonb_build_object('paymentId',v_payment_id,'reconciliationStatus','unreconciled','source',p_source));

  v_response := jsonb_build_object('paymentId',v_payment_id,'publicReference',v_public_reference,'receiptDocumentId',v_receipt_document_id,
    'reconciliationStatus','unreconciled','unappliedMinor',v_unapplied_minor);
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='payment',resource_id=v_payment_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='RecordManualPayment' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;

-- Lists renters on a lease that starts later too, and names the property so a receipt can be uploaded to it.
create or replace function public.get_manual_payment_options()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('tenancies',coalesce(jsonb_agg(jsonb_build_object(
    'organizationId',t.organization_id,'tenancyId',t.id,'propertyId',t.property_id,'tenancyStatus',t.status,'propertyName',p.name,'unitCode',u.unit_code,'householdName',h.display_name,
    'currencyCode',l.currency_code,
    'evidenceThresholdMinor',case when coalesce(o.settings->>'manual_payment_evidence_threshold_minor','')~'^[0-9]+$' then (o.settings->>'manual_payment_evidence_threshold_minor')::bigint else 0 end,
    'charges',coalesce((select jsonb_agg(jsonb_build_object(
      'chargeId',c.id,'description',c.description,'dueDate',c.due_date,'amountMinor',c.amount_minor,
      'allocatedMinor',coalesce(a.allocated_minor,0),'remainingMinor',greatest(c.amount_minor-coalesce(a.allocated_minor,0)-private.reserved_rent_minor(t.organization_id,c.id),0)
    ) order by c.due_date,c.created_at) from public.charges c left join lateral (
      select sum(pa.amount_minor) as allocated_minor from public.payment_allocations pa where pa.charge_id=c.id and pa.reversed_at is null
    ) a on true where c.tenancy_id=t.id and c.status in ('open','partially_paid')),'[]'::jsonb),
    'evidenceDocuments',coalesce((select jsonb_agg(jsonb_build_object('documentId',d.id,'title',d.title) order by d.created_at desc)
      from public.documents d where d.organization_id=t.organization_id and d.status='active' and d.source<>'system_generated'
        and (d.property_id is null or d.property_id=t.property_id) and (d.unit_id is null or d.unit_id=t.unit_id)
        and (d.tenancy_id is null or d.tenancy_id=t.id)
        and exists(select 1 from public.document_versions dv where dv.document_id=d.id and dv.organization_id=d.organization_id and dv.upload_status='clean')),'[]'::jsonb)
  ) order by p.name,u.unit_code),'[]'::jsonb))
  from public.tenancies t
  join public.organizations o on o.id=t.organization_id
  join public.properties p on p.id=t.property_id
  join public.units u on u.id=t.unit_id
  join public.households h on h.id=t.household_id
  join public.leases l on l.id=t.lease_id
  join public.receivable_accounts r on r.organization_id=t.organization_id and r.id=t.receivable_account_id
  join public.accounting_books b on b.organization_id=t.organization_id and b.id=r.accounting_book_id
  where t.status in ('scheduled','active','notice_given','move_out_in_progress','closed')
    and private.has_property_access(t.property_id,'finance.manage')
    and (t.status<>'closed' or (
      r.status='active' and b.status='open' and exists (
        select 1 from public.charges c
        where c.organization_id=t.organization_id and c.tenancy_id=t.id and c.status in ('open','partially_paid')
      )
    ))
$$;

-- Credit held by a check or cash payment is applied and reversed with the same command as online credit.
create or replace function public.transition_unapplied_rent_cash(
  p_organization_id uuid,
  p_payment_id uuid,
  p_expected_version integer,
  p_action text,
  p_allocations jsonb,
  p_application_journal_id uuid,
  p_reason text,
  p_operation_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_scope text;
  v_payment public.payments%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_reason text := btrim(coalesce(p_reason,''));
  v_request_hash text;
  v_allocations jsonb;
  v_allocation_count integer;
  v_original_amount bigint;
  v_amount bigint;
  v_unapplied_minor bigint;
  v_unapplied_account uuid;
  v_receivable_account uuid;
  v_charge_ids uuid[];
  v_journal uuid := gen_random_uuid();
  v_event_type text;
  v_correlation uuid := gen_random_uuid();
  v_response jsonb;
  v_now timestamptz;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_operation_key is null or p_expected_version is null or p_expected_version<1 or p_payment_id is null
    or length(v_reason) not between 3 and 1000 or p_action is null or p_action not in ('apply','reverse') then
    raise exception using errcode='22023',message='INVALID_CASH_APPLICATION';
  end if;
  if p_action='apply' then
    if p_application_journal_id is not null or jsonb_typeof(p_allocations) is distinct from 'array' then
      raise exception using errcode='22023',message='INVALID_CASH_ALLOCATION';
    end if;
    if jsonb_array_length(p_allocations) not between 1 and 100 or exists(
      select 1 from jsonb_array_elements(p_allocations) a
      where jsonb_typeof(a)<>'object' or coalesce(a->>'amountMinor','') !~ '^[1-9][0-9]{0,15}$'
        or coalesce(a->>'chargeId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    ) then raise exception using errcode='22023',message='INVALID_CASH_ALLOCATION'; end if;
    select jsonb_agg(jsonb_build_object('chargeId',charge_id,'amountMinor',amount) order by charge_id),
      array_agg(charge_id order by charge_id),count(*)::integer,sum(amount)::bigint
    into v_allocations,v_charge_ids,v_allocation_count,v_amount
    from (select (a->>'chargeId')::uuid charge_id,(a->>'amountMinor')::bigint amount from jsonb_array_elements(p_allocations) a) requested;
    if (select count(distinct charge_id) from unnest(v_charge_ids) as charge_id)<>v_allocation_count
      or v_amount>9007199254740991 then
      raise exception using errcode='22023',message='INVALID_CASH_ALLOCATION';
    end if;
  elsif p_application_journal_id is null or p_allocations is not null then
    raise exception using errcode='22023',message='INVALID_CASH_APPLICATION_REVERSAL';
  end if;

  select p.* into v_payment from public.payments p
  where p.organization_id=p_organization_id and p.id=p_payment_id;
  if not found then raise exception using errcode='P0002',message='PAYMENT_NOT_FOUND'; end if;
  select t.* into strict v_tenancy from public.tenancies t
  where t.organization_id=p_organization_id and t.id=v_payment.tenancy_id;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_actor_scope:='user:'||v_actor::text;
  v_request_hash:=encode(sha256(convert_to(jsonb_build_array(p_payment_id,p_expected_version,p_action,
    v_allocations,p_application_journal_id,v_reason)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',p_organization_id,v_actor_scope,'TransitionUnappliedRentCash',p_operation_key),0));
  select r.* into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_scope=v_actor_scope
    and r.route='TransitionUnappliedRentCash' and r.idempotency_key=p_operation_key::text;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    return v_previous.response_body;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stripe-payment|'||p_payment_id::text,0));
  select p.* into strict v_payment from public.payments p
  where p.organization_id=p_organization_id and p.id=p_payment_id for update;
  if v_payment.version<>p_expected_version then
    raise exception using errcode='40001',message='PAYMENT_VERSION_CONFLICT';
  end if;
  if v_payment.status not in ('succeeded','partially_refunded') or v_payment.journal_transaction_id is null
    or exists(select 1 from public.payment_refunds r where r.payment_id=p_payment_id and r.status in ('requested','pending')) then
    raise exception using errcode='23514',message='PAYMENT_CASH_NOT_EDITABLE';
  end if;
  if not exists(select 1 from public.accounting_books b where b.organization_id=p_organization_id
    and b.id=v_payment.accounting_book_id and b.status='open') then
    raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN';
  end if;
  select p.* into strict v_property from public.properties p
  where p.organization_id=p_organization_id and p.id=v_tenancy.property_id;
  v_unapplied_minor:=private.payment_unapplied_minor(p_organization_id,p_payment_id);
  if p_action='apply' then
    if v_amount>v_unapplied_minor then raise exception using errcode='23514',message='UNAPPLIED_CASH_EXCEEDED'; end if;
    perform c.id from public.charges c
    where c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id and c.id=any(v_charge_ids)
    order by c.id for update;
    if (
      select count(*) from public.charges c
      where c.id=any(v_charge_ids) and c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id
        and c.accounting_book_id=v_payment.accounting_book_id and c.receivable_account_id=v_payment.receivable_account_id
        and c.currency_code=v_payment.currency_code and c.status in ('open','partially_paid')
        and lower(c.charge_type) not in ('security_deposit','deposit')
    )<>v_allocation_count then
      raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE';
    end if;
    if exists(
      select 1 from jsonb_to_recordset(v_allocations) a("chargeId" uuid,"amountMinor" bigint)
      join public.charges c on c.id=a."chargeId"
      where a."amountMinor">c.amount_minor
        -coalesce((select sum(pa.amount_minor) from public.payment_allocations pa
          where pa.charge_id=c.id and pa.reversed_at is null),0)
        -private.reserved_rent_minor(p_organization_id,c.id)
    ) then raise exception using errcode='23514',message='ALLOCATION_EXCEEDS_AVAILABLE'; end if;
    v_event_type:='payment.unapplied_allocated';
  else
    select sum(e.debit_minor)::bigint into v_original_amount
    from public.journal_transactions j
    join public.journal_entries e on e.organization_id=j.organization_id and e.journal_transaction_id=j.id
    join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
      and a.accounting_book_id=e.accounting_book_id and a.account_code='2010'
    where j.organization_id=p_organization_id and j.id=p_application_journal_id
      and j.unapplied_payment_id=p_payment_id and j.transaction_type='payment_unapplied_application';
    if v_original_amount is null or v_original_amount<=0 then
      raise exception using errcode='P0002',message='CASH_APPLICATION_NOT_FOUND';
    end if;
    select coalesce(sum(a.amount_minor),0)::bigint,array_agg(a.charge_id order by a.charge_id)
    into v_amount,v_charge_ids
    from public.payment_allocations a
    where a.organization_id=p_organization_id and a.payment_id=p_payment_id and a.reversed_at is null
      and a.cash_application_journal_id=p_application_journal_id;
    if v_amount<>v_original_amount then
      raise exception using errcode='23514',message='CASH_APPLICATION_CHANGED';
    end if;
    perform c.id from public.charges c
    where c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id and c.id=any(v_charge_ids)
    order by c.id for update;
    if exists(select 1 from public.charges c where c.organization_id=p_organization_id
      and c.id=any(v_charge_ids) and c.status not in ('open','partially_paid','paid')) then
      raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE';
    end if;
    v_event_type:='payment.unapplied_allocation_reversed';
  end if;

  v_now:=clock_timestamp();
  v_unapplied_account:=private.unapplied_cash_account_id(p_organization_id,v_payment.accounting_book_id);
  select a.id into v_receivable_account from public.ledger_accounts a
  where a.organization_id=p_organization_id and a.accounting_book_id=v_payment.accounting_book_id
    and a.account_code='1100' and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;

  insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,transaction_type,
    effective_date,source_type,source_id,idempotency_key,currency_code,correlation_id,
    reversal_of_transaction_id,created_by,metadata,unapplied_payment_id)
  values(v_journal,p_organization_id,v_payment.operating_entity_id,v_payment.accounting_book_id,
    case when p_action='apply' then 'payment_unapplied_application' else 'payment_unapplied_application_reversed' end,
    (v_now at time zone v_property.time_zone)::date,'payment',p_payment_id,
    'unapplied-rent-cash:'||p_operation_key,v_payment.currency_code,v_correlation,p_application_journal_id,v_actor,
    jsonb_build_object('paymentId',p_payment_id,'amountMinor',v_amount,'reason',v_reason,
      'requestedAllocations',v_allocations,'chargeIds',v_charge_ids),p_payment_id);
  insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,
    debit_minor,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
  values
    (v_journal,p_organization_id,v_payment.accounting_book_id,v_unapplied_account,
      case when p_action='apply' then v_amount else 0 end,case when p_action='reverse' then v_amount else 0 end,
      v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,v_reason),
    (v_journal,p_organization_id,v_payment.accounting_book_id,v_receivable_account,
      case when p_action='reverse' then v_amount else 0 end,case when p_action='apply' then v_amount else 0 end,
      v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,v_reason);

  if p_action='apply' then
    insert into public.payment_allocations(organization_id,payment_id,charge_id,amount_minor,allocated_by,allocated_at,cash_application_journal_id)
    select p_organization_id,p_payment_id,a."chargeId",a."amountMinor",v_actor,v_now,v_journal
    from jsonb_to_recordset(v_allocations) a("chargeId" uuid,"amountMinor" bigint);
    v_unapplied_minor:=v_unapplied_minor-v_amount;
  else
    update public.payment_allocations set reversed_at=v_now,reversal_reason=v_reason
    where organization_id=p_organization_id and payment_id=p_payment_id
      and cash_application_journal_id=p_application_journal_id and reversed_at is null;
    v_unapplied_minor:=v_unapplied_minor+v_amount;
  end if;
  update public.charges c set status=case
    when totals.allocated_minor=0 then 'open'::public.charge_status
    when totals.allocated_minor=c.amount_minor then 'paid'::public.charge_status
    else 'partially_paid'::public.charge_status end
  from (
    select selected.charge_id,coalesce(sum(a.amount_minor) filter (where a.reversed_at is null),0) as allocated_minor
    from unnest(v_charge_ids) selected(charge_id)
    left join public.payment_allocations a on a.charge_id=selected.charge_id
    group by selected.charge_id
  ) totals where c.organization_id=p_organization_id and c.id=totals.charge_id;
  update public.payments p set version=version+1 where p.id=p_payment_id;

  v_response:=jsonb_build_object('paymentId',p_payment_id,'action',p_action,'journalTransactionId',v_journal,
    'amountMinor',v_amount,'unappliedMinor',v_unapplied_minor,'version',v_payment.version+1);
  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,
    request_hash,state,response_status,response_body,resource_type,resource_id,expires_at,completed_at)
  values(p_organization_id,v_actor,v_actor_scope,'TransitionUnappliedRentCash',p_operation_key::text,
    v_request_hash,'completed',201,v_response,'payment',p_payment_id,now()+interval '24 hours',now());
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,after_data)
  values(p_organization_id,v_actor,'user',v_event_type,'payment',p_payment_id,v_correlation,v_reason,v_response);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,v_event_type,'payment',p_payment_id,v_correlation,v_response);
  return v_response;
end;
$$;

create or replace function public.get_payment_detail(p_organization_id uuid,p_payment_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_detail jsonb;
  v_payment public.payments%rowtype;
  v_property_id uuid;
  v_unapplied bigint;
  v_can_manage boolean;
  v_editable boolean;
  v_corrections jsonb;
  v_allocations jsonb := '[]'::jsonb;
  v_applications jsonb := '[]'::jsonb;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  v_detail := public.get_payment_detail(p_payment_id);
  select p.* into strict v_payment from public.payments p
  where p.organization_id=p_organization_id and p.id=p_payment_id;
  select t.property_id into strict v_property_id from public.tenancies t
  where t.organization_id=p_organization_id and t.id=v_payment.tenancy_id;
  v_unapplied := private.payment_unapplied_minor(p_organization_id,p_payment_id);
  v_can_manage := private.has_property_access(v_property_id,'finance.manage');
  v_editable := v_can_manage
    and v_payment.status in ('succeeded','partially_refunded')
    and not exists(select 1 from public.payment_refunds r where r.payment_id=p_payment_id and r.status in ('pending','requested'));
  if v_editable then
    select coalesce(jsonb_agg(jsonb_build_object('chargeId',c.id,'description',c.description,'availableMinor',available.amount)
      order by c.due_date,c.id),'[]'::jsonb)
    into v_allocations
    from public.charges c
    cross join lateral (
      select c.amount_minor-coalesce((select sum(a.amount_minor) from public.payment_allocations a
        where a.charge_id=c.id and a.reversed_at is null),0)-private.reserved_rent_minor(p_organization_id,c.id) as amount
    ) available
    where v_unapplied>0 and c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id
      and c.accounting_book_id=v_payment.accounting_book_id and c.receivable_account_id=v_payment.receivable_account_id
      and c.currency_code=v_payment.currency_code and c.status in ('open','partially_paid')
      and lower(c.charge_type) not in ('security_deposit','deposit') and available.amount>0;
    select coalesce(jsonb_agg(jsonb_build_object('journalId',j.id,'amountMinor',j.metadata->'amountMinor',
      'postedAt',j.posted_at,'reason',j.metadata->>'reason') order by j.posted_at desc,j.id desc),'[]'::jsonb)
    into v_applications
    from public.journal_transactions j
    where j.organization_id=p_organization_id and j.unapplied_payment_id=p_payment_id
      and j.transaction_type='payment_unapplied_application'
      and (j.metadata->>'amountMinor')::bigint=(
        select sum(a.amount_minor)
        from public.payment_allocations a join public.charges c on c.organization_id=a.organization_id and c.id=a.charge_id
        where a.organization_id=p_organization_id and a.payment_id=p_payment_id and a.cash_application_journal_id=j.id
          and a.reversed_at is null and c.status in ('open','partially_paid','paid')
      );
  end if;
  if v_can_manage and v_payment.payment_source<>'provider' and jsonb_array_length(v_detail->'corrections')>0 then
    select jsonb_agg(case when a.id is null then item.value
      else item.value||jsonb_build_object('referenceChange',jsonb_build_object(
        'before',a.before_data->'externalReference','after',a.after_data->'externalReference'
      )) end order by item.ordinality)
    into v_corrections
    from jsonb_array_elements(v_detail->'corrections') with ordinality as item(value,ordinality)
    left join audit.audit_events a on a.id=(item.value->>'correctionId')::uuid
      and a.organization_id=p_organization_id and a.resource_type='payment' and a.resource_id=p_payment_id
      and a.action_code='payment.corrected' and a.after_data->>'correctionType'='metadata_correction'
      and a.after_data->'version'=item.value->'version'
      and jsonb_typeof(a.before_data->'externalReference') in ('string','null')
      and jsonb_typeof(a.after_data->'externalReference') in ('string','null')
      and a.before_data->'externalReference' is distinct from a.after_data->'externalReference';
    v_detail := jsonb_set(v_detail,'{corrections}',v_corrections);
  end if;
  return v_detail||jsonb_build_object('unappliedMinor',v_unapplied,'unappliedTargets',v_allocations,
    'reversibleCashApplications',v_applications,
    'propertyTimeZone',(select p.time_zone from public.properties p where p.organization_id=p_organization_id and p.id=v_property_id));
end;
$$;

create or replace function public.get_operator_payment_summary()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object(
    'paymentId',pay.id,'publicReference',pay.public_reference,'propertyName',p.name,'unitCode',u.unit_code,'householdName',h.display_name,
    'source',pay.payment_source,'amountMinor',pay.amount_minor,'currencyCode',pay.currency_code,'status',pay.status,
    'reconciliationStatus',pay.reconciliation_status,'receivedAt',pay.received_at,'allocatedMinor',coalesce(a.allocated_minor,0),
    'unappliedMinor',case when pay.journal_transaction_id is not null
      then private.payment_unapplied_minor(pay.organization_id,pay.id) else 0 end,
    'externalReference',pay.manual_external_reference,'receiptDocumentId',pay.receipt_document_id
  ) order by pay.received_at desc,pay.created_at desc),'[]'::jsonb))
  from public.payments pay
  join public.tenancies t on t.id=pay.tenancy_id
  join public.properties p on p.id=t.property_id
  join public.units u on u.id=t.unit_id
  join public.households h on h.id=t.household_id
  left join lateral (select sum(pa.amount_minor) as allocated_minor from public.payment_allocations pa where pa.payment_id=pay.id and pa.reversed_at is null) a on true
  where private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage')
$$;

create or replace function public.get_operator_payment_register(
  p_organization_id uuid,
  p_reference text,
  p_after_id uuid,
  p_after_date text,
  p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_reference text := lower(btrim(coalesce(p_reference,'')));
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 or char_length(v_reference)>160
    or ((p_after_id is null) <> (p_after_date is null)) or char_length(p_after_date)>48 then
    raise exception using errcode='22023',message='INVALID_PAYMENT_REGISTER_REQUEST';
  end if;

  return (
    with allowed_properties as materialized (
      select p.id from public.properties p where p.organization_id=p_organization_id
        and (private.has_property_access(p.id,'finance.read') or private.has_property_access(p.id,'finance.manage'))
    ), scoped as not materialized (
      select pay.*,t.property_id,t.unit_id,t.household_id
      from public.payments pay
      join public.tenancies t on t.id=pay.tenancy_id and t.organization_id=pay.organization_id
      join allowed_properties p on p.id=t.property_id
      where pay.organization_id=p_organization_id
    ), counts as (
      select count(*) filter (where status in ('succeeded','partially_refunded','refunded')) as collected,
        count(*) filter (where status in ('pending','created','failed','returned') or case
          when status in ('succeeded','partially_refunded')
            and journal_transaction_id is not null then private.payment_unapplied_minor(organization_id,id)>0
          else false end) as review
      from scoped
    ), matching as not materialized (
      select * from scoped
      where v_reference='' or lower(public_reference)=v_reference or lower(manual_external_reference)=v_reference
    ), cursor_row as (
      select id,received_at from matching where id=p_after_id
        and coalesce(to_jsonb(received_at)#>>'{}','unrecorded')=p_after_date
    ), valid as (
      select p_after_id is null or exists(select 1 from cursor_row) as cursor_valid
    ), preceding as (
      select count(*) as start from matching m cross join cursor_row c
      where (m.received_at is null,coalesce(m.received_at,'infinity'),m.id)
        >= (c.received_at is null,coalesce(c.received_at,'infinity'),c.id)
    ), page as materialized (
      select m.* from matching m
      where p_after_id is null or exists (
        select 1 from cursor_row c
        where (m.received_at is null,coalesce(m.received_at,'infinity'),m.id)
          < (c.received_at is null,coalesce(c.received_at,'infinity'),c.id)
      )
      order by m.received_at desc nulls first,m.id desc limit p_limit
    ), result as (
      select coalesce(jsonb_agg(jsonb_build_object(
        'paymentId',pay.id,'publicReference',pay.public_reference,'propertyName',p.name,'unitCode',u.unit_code,
        'householdName',h.display_name,'source',pay.payment_source,'amountMinor',pay.amount_minor,
        'currencyCode',pay.currency_code,'status',pay.status,'reconciliationStatus',pay.reconciliation_status,
        'receivedAt',pay.received_at,'externalReference',pay.manual_external_reference,'receiptDocumentId',pay.receipt_document_id
      ) order by pay.received_at desc nulls first,pay.id desc),'[]'::jsonb) as items
      from page pay
      join public.properties p on p.id=pay.property_id and p.organization_id=pay.organization_id
      join public.units u on u.id=pay.unit_id and u.organization_id=pay.organization_id
      join public.households h on h.id=pay.household_id and h.organization_id=pay.organization_id
    )
    select jsonb_build_object('items',items,'total',(select count(*) from matching),
      'start',start,'invalidPage',not cursor_valid,'collected',collected,'review',review)
    from result cross join counts cross join preceding cross join valid
  );
end;
$$;

-- Reversing a payment that held credit takes the credit back too; replacing its allocations is refused.
create or replace function public.reverse_or_correct_payment(
  p_payment_id uuid,
  p_correction_type text,
  p_reason text,
  p_expected_status text,
  p_expected_version integer,
  p_replacement_allocations jsonb,
  p_metadata_correction jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_actor_scope text;
  v_payment public.payments%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_request_hash text;
  v_canonical_allocations jsonb;
  v_allocation_count integer;
  v_allocation_sum bigint;
  v_before_allocations jsonb;
  v_after_allocations jsonb;
  v_affected_charge_ids uuid[];
  v_ar_account_id uuid;
  v_cash_account_id uuid;
  v_corrective_journal_id uuid;
  v_correlation_id uuid := gen_random_uuid();
  v_new_status public.payment_status;
  v_new_version integer;
  v_corrected_at timestamptz := now();
  v_response jsonb;
  v_allocation record;
  v_new_manual_reason text;
  v_new_external_reference text;
  v_unapplied_minor bigint;
  v_allocated_minor bigint;
  v_unapplied_account_id uuid;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_correction_type not in ('return','reversal','allocation_correction','metadata_correction') then
    raise exception using errcode='23514',message='INVALID_CORRECTION_TYPE';
  end if;
  if length(trim(coalesce(p_reason,''))) not between 3 and 1000 then
    raise exception using errcode='23514',message='CORRECTION_REASON_REQUIRED';
  end if;
  if p_expected_version is null or p_expected_version<1 then
    raise exception using errcode='23514',message='EXPECTED_VERSION_REQUIRED';
  end if;
  if p_expected_status is null or length(trim(p_expected_status)) not between 1 and 40 then
    raise exception using errcode='23514',message='EXPECTED_STATUS_REQUIRED';
  end if;

  select p.* into v_payment from public.payments p where p.id=p_payment_id;
  if not found then raise exception using errcode='P0002',message='PAYMENT_NOT_FOUND'; end if;
  select t.* into v_tenancy from public.tenancies t
  where t.id=v_payment.tenancy_id and t.organization_id=v_payment.organization_id;
  select p.* into v_property from public.properties p
  where p.id=v_tenancy.property_id and p.organization_id=v_payment.organization_id;
  if not private.has_property_access(v_property.id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  if v_payment.payment_source='provider' then
    raise exception using errcode='23514',message='PROVIDER_PAYMENT_REQUIRES_REFUND_WORKFLOW';
  end if;

  if p_correction_type='allocation_correction' then
    if jsonb_typeof(p_replacement_allocations)<>'array'
      or jsonb_array_length(p_replacement_allocations) not between 1 and 100 then
      raise exception using errcode='23514',message='INVALID_REPLACEMENT_ALLOCATIONS';
    end if;
    if exists(
      select 1 from jsonb_array_elements(p_replacement_allocations) a
      where jsonb_typeof(a)<>'object' or coalesce(a->>'chargeId','')=''
        or coalesce(a->>'amountMinor','') !~ '^[1-9][0-9]*$'
        or (a->>'amountMinor')::numeric>9007199254740991
    ) then raise exception using errcode='23514',message='INVALID_REPLACEMENT_ALLOCATIONS'; end if;
    begin
      select jsonb_agg(jsonb_build_object('chargeId',x.charge_id,'amountMinor',x.amount_minor) order by x.charge_id),count(*),sum(x.amount_minor)
      into v_canonical_allocations,v_allocation_count,v_allocation_sum
      from (
        select (a->>'chargeId')::uuid as charge_id,(a->>'amountMinor')::bigint as amount_minor
        from jsonb_array_elements(p_replacement_allocations) a
      ) x;
    exception when invalid_text_representation then
      raise exception using errcode='22P02',message='INVALID_ALLOCATION_CHARGE_ID';
    end;
    if (select count(distinct (a->>'chargeId')::uuid) from jsonb_array_elements(p_replacement_allocations) a)<>v_allocation_count then
      raise exception using errcode='23505',message='DUPLICATE_ALLOCATION_CHARGE';
    end if;
    if v_allocation_sum<>v_payment.amount_minor then
      raise exception using errcode='23514',message='ALLOCATION_TOTAL_MISMATCH';
    end if;
  elsif p_replacement_allocations is not null then
    raise exception using errcode='23514',message='REPLACEMENT_ALLOCATIONS_NOT_ALLOWED';
  end if;

  if p_correction_type='metadata_correction' then
    if jsonb_typeof(p_metadata_correction)<>'object'
      or not (p_metadata_correction ? 'manualReason' or p_metadata_correction ? 'externalReference')
      or exists(select 1 from jsonb_object_keys(p_metadata_correction) k where k not in ('manualReason','externalReference')) then
      raise exception using errcode='23514',message='INVALID_METADATA_CORRECTION';
    end if;
    v_new_manual_reason := case when p_metadata_correction ? 'manualReason' then nullif(trim(p_metadata_correction->>'manualReason'),'') else v_payment.manual_reason end;
    v_new_external_reference := case when p_metadata_correction ? 'externalReference' then nullif(trim(p_metadata_correction->>'externalReference'),'') else v_payment.manual_external_reference end;
    if v_new_manual_reason is null or length(v_new_manual_reason) not between 3 and 1000
      or (v_new_external_reference is not null and length(v_new_external_reference)>160) then
      raise exception using errcode='23514',message='INVALID_METADATA_CORRECTION';
    end if;
    if v_new_external_reference is not null and exists(
      select 1 from public.payments p where p.organization_id=v_payment.organization_id and p.id<>v_payment.id
        and p.payment_source=v_payment.payment_source and lower(p.manual_external_reference)=lower(v_new_external_reference)
    ) then raise exception using errcode='23505',message='DUPLICATE_EXTERNAL_REFERENCE'; end if;
  elsif p_metadata_correction is not null then
    raise exception using errcode='23514',message='METADATA_CORRECTION_NOT_ALLOWED';
  end if;

  v_actor_scope := 'user:'||v_actor_id::text;
  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'paymentId',p_payment_id,'correctionType',p_correction_type,'reason',trim(p_reason),
    'expectedStatus',p_expected_status,'expectedVersion',p_expected_version,
    'replacementAllocations',v_canonical_allocations,'metadataCorrection',p_metadata_correction
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',v_payment.organization_id,v_actor_scope,'ReverseOrCorrectPayment',trim(p_idempotency_key)),0));
  select * into v_previous from private.idempotency_records r
  where r.organization_id=v_payment.organization_id and r.actor_scope=v_actor_scope
    and r.route='ReverseOrCorrectPayment' and r.idempotency_key=trim(p_idempotency_key);
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select p.* into v_payment from public.payments p where p.id=p_payment_id for update;
  if v_payment.status::text<>p_expected_status then raise exception using errcode='40001',message='PAYMENT_STATUS_CONFLICT'; end if;
  if v_payment.version<>p_expected_version then raise exception using errcode='40001',message='PAYMENT_VERSION_CONFLICT'; end if;
  if v_payment.status<>'succeeded' then
    raise exception using errcode='23514',message='PAYMENT_NOT_CORRECTABLE';
  end if;
  -- Credit a payment holds or held moves through Apply and Reverse on the payment page; swapping its
  -- allocations here would leave that history behind.
  v_unapplied_minor := private.payment_unapplied_minor(v_payment.organization_id,v_payment.id);
  if p_correction_type='allocation_correction' and exists(select 1 from public.journal_transactions j
    where j.organization_id=v_payment.organization_id and j.unapplied_payment_id=v_payment.id) then
    raise exception using errcode='23514',message='UNAPPLIED_CASH_CORRECTION_NOT_SUPPORTED';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationId',pa.id,'chargeId',pa.charge_id,'amountMinor',pa.amount_minor
  ) order by pa.charge_id,pa.allocated_at),'[]'::jsonb)
  into v_before_allocations from public.payment_allocations pa
  where pa.payment_id=v_payment.id and pa.reversed_at is null;
  select coalesce(sum(pa.amount_minor),0)::bigint into v_allocated_minor
  from public.payment_allocations pa where pa.payment_id=v_payment.id and pa.reversed_at is null;
  -- Every unit of the payment is either on a charge or held as credit; a reversal undoes exactly both.
  if p_correction_type in ('return','reversal') and v_allocated_minor+v_unapplied_minor<>v_payment.amount_minor then
    raise exception using errcode='23514',message='PAYMENT_CASH_STATE_INVALID';
  end if;

  if p_correction_type='allocation_correction' then
    perform c.id from public.charges c
    join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
    order by c.id for update;
    if (
      select count(*) from public.charges c
      join jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint) on a."chargeId"=c.id
      where c.organization_id=v_payment.organization_id and c.tenancy_id=v_payment.tenancy_id
        and c.accounting_book_id=v_payment.accounting_book_id and c.receivable_account_id=v_payment.receivable_account_id
        and c.currency_code=v_payment.currency_code and c.status in ('open','partially_paid','paid')
    )<>v_allocation_count then raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE'; end if;
    if exists(
      select 1 from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
      join public.charges c on c.id=a."chargeId"
      left join lateral (
        select coalesce(sum(pa.amount_minor),0) as allocated_minor
        from public.payment_allocations pa
        where pa.charge_id=c.id and pa.payment_id<>v_payment.id and pa.reversed_at is null
      ) totals on true
      where a."amountMinor">c.amount_minor-totals.allocated_minor-private.reserved_rent_minor(v_payment.organization_id,c.id)
    ) then raise exception using errcode='23514',message='CHARGE_OVERALLOCATED'; end if;
  end if;

  select coalesce(array_agg(distinct charge_id),'{}'::uuid[]) into v_affected_charge_ids
  from (
    select pa.charge_id from public.payment_allocations pa where pa.payment_id=v_payment.id and pa.reversed_at is null
    union all
    select a."chargeId" from jsonb_to_recordset(coalesce(v_canonical_allocations,'[]'::jsonb)) a("chargeId" uuid,"amountMinor" bigint)
  ) affected;

  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at)
  values (v_payment.organization_id,v_actor_id,v_actor_scope,'ReverseOrCorrectPayment',trim(p_idempotency_key),v_request_hash,now()+interval '24 hours');

  if p_correction_type in ('return','reversal','allocation_correction') then
    update public.payment_allocations pa
    set reversed_at=v_corrected_at,reversal_reason=trim(p_reason)
    where pa.payment_id=v_payment.id and pa.reversed_at is null;
  end if;
  if p_correction_type='allocation_correction' then
    for v_allocation in
      select a."chargeId" as charge_id,a."amountMinor" as amount_minor
      from jsonb_to_recordset(v_canonical_allocations) a("chargeId" uuid,"amountMinor" bigint)
      order by a."chargeId"
    loop
      insert into public.payment_allocations(organization_id,payment_id,charge_id,amount_minor,allocated_by)
      values (v_payment.organization_id,v_payment.id,v_allocation.charge_id,v_allocation.amount_minor,v_actor_id);
    end loop;
  end if;

  if p_correction_type in ('return','reversal','allocation_correction') then
    update public.charges c set status=case
      when totals.allocated_minor=0 then 'open'::public.charge_status
      when totals.allocated_minor=c.amount_minor then 'paid'::public.charge_status
      else 'partially_paid'::public.charge_status end
    from (
      select affected.charge_id,coalesce(sum(pa.amount_minor) filter (where pa.reversed_at is null),0) as allocated_minor
      from unnest(v_affected_charge_ids) affected(charge_id)
      left join public.payment_allocations pa on pa.charge_id=affected.charge_id
      group by affected.charge_id
    ) totals
    where c.id=totals.charge_id and c.status in ('open','partially_paid','paid');
  end if;

  if p_correction_type in ('return','reversal','allocation_correction') then
    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
    values (v_payment.organization_id,v_payment.accounting_book_id,'1100','Accounts receivable','asset','debit')
    on conflict (accounting_book_id,account_code) do nothing;
    select a.id into v_ar_account_id from public.ledger_accounts a
    where a.accounting_book_id=v_payment.accounting_book_id and a.account_code='1100'
      and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
    if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;
    if p_correction_type in ('return','reversal') then
      select e.ledger_account_id into v_cash_account_id
      from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
      where e.journal_transaction_id=v_payment.journal_transaction_id and e.debit_minor>0 and a.account_code<>'1100'
      order by e.id limit 1;
      if not found then raise exception using errcode='23514',message='ORIGINAL_PAYMENT_JOURNAL_INVALID'; end if;
    else
      v_cash_account_id := v_ar_account_id;
    end if;
    v_corrective_journal_id := gen_random_uuid();
    insert into public.journal_transactions(
      id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,
      idempotency_key,currency_code,correlation_id,reversal_of_transaction_id,created_by,metadata,unapplied_payment_id
    ) values (
      v_corrective_journal_id,v_payment.organization_id,v_payment.operating_entity_id,v_payment.accounting_book_id,
      p_correction_type,(v_corrected_at at time zone v_property.time_zone)::date,'payment_correction',v_payment.id,
      'payment-correction:'||trim(p_idempotency_key),v_payment.currency_code,v_correlation_id,
      case when p_correction_type in ('return','reversal') then v_payment.journal_transaction_id else null end,
      v_actor_id,jsonb_build_object('correctionType',p_correction_type,'reason',trim(p_reason),'beforeAllocations',v_before_allocations,'replacementAllocations',v_canonical_allocations),
      case when p_correction_type in ('return','reversal') and v_unapplied_minor>0 then v_payment.id end
    );
    -- A reversal reopens what the payment paid (1100) and takes back any credit it still held (2010).
    if p_correction_type='allocation_correction' or v_allocated_minor>0 then
      insert into public.journal_entries(
        journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,
        property_id,unit_id,tenancy_id,receivable_account_id,memo
      ) values (
        v_corrective_journal_id,v_payment.organization_id,v_payment.accounting_book_id,v_ar_account_id,
        case when p_correction_type='allocation_correction' then v_payment.amount_minor else v_allocated_minor end,
        v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,
        case when p_correction_type='allocation_correction' then 'Allocation correction control entry' else 'Resident receivable reopened' end
      );
    end if;
    if p_correction_type in ('return','reversal') and v_unapplied_minor>0 then
      v_unapplied_account_id := private.unapplied_cash_account_id(v_payment.organization_id,v_payment.accounting_book_id);
      insert into public.journal_entries(
        journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,
        property_id,unit_id,tenancy_id,receivable_account_id,memo
      ) values (
        v_corrective_journal_id,v_payment.organization_id,v_payment.accounting_book_id,v_unapplied_account_id,v_unapplied_minor,
        v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,'Resident credit reversed'
      );
    end if;
    insert into public.journal_entries(
      journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,
      property_id,unit_id,tenancy_id,receivable_account_id,memo
    ) values (
      v_corrective_journal_id,v_payment.organization_id,v_payment.accounting_book_id,v_cash_account_id,v_payment.amount_minor,
      v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,
      case when p_correction_type='allocation_correction' then 'Allocation correction control entry' else 'Manual payment economic effect reversed' end
    );
  end if;

  v_new_status := case p_correction_type
    when 'return' then 'returned'::public.payment_status
    when 'reversal' then 'reversed'::public.payment_status
    else v_payment.status end;
  v_new_version := v_payment.version+1;
  update public.payments p set
    status=v_new_status,
    version=v_new_version,
    manual_reason=case when p_correction_type='metadata_correction' then v_new_manual_reason else p.manual_reason end,
    manual_external_reference=case when p_correction_type='metadata_correction' then v_new_external_reference else p.manual_external_reference end
  where p.id=v_payment.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'allocationId',pa.id,'chargeId',pa.charge_id,'amountMinor',pa.amount_minor
  ) order by pa.charge_id,pa.allocated_at),'[]'::jsonb)
  into v_after_allocations from public.payment_allocations pa
  where pa.payment_id=v_payment.id and pa.reversed_at is null;

  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,before_data,after_data
  ) values (
    v_payment.organization_id,v_actor_id,'user','payment.corrected','payment',v_payment.id,v_correlation_id,trim(p_reason),
    jsonb_build_object('status',v_payment.status,'version',v_payment.version,'manualReason',v_payment.manual_reason,'externalReference',v_payment.manual_external_reference,'allocations',v_before_allocations),
    jsonb_build_object('correctionType',p_correction_type,'status',v_new_status,'version',v_new_version,'manualReason',case when p_correction_type='metadata_correction' then v_new_manual_reason else v_payment.manual_reason end,'externalReference',case when p_correction_type='metadata_correction' then v_new_external_reference else v_payment.manual_external_reference end,'allocations',v_after_allocations,'correctiveJournalTransactionId',v_corrective_journal_id,'correctedAt',v_corrected_at)
  );
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (v_payment.organization_id,'payment.corrected','payment',v_payment.id,v_correlation_id,jsonb_build_object(
    'paymentId',v_payment.id,'correctionType',p_correction_type,'paymentStatus',v_new_status,'version',v_new_version,
    'correctiveJournalTransactionId',v_corrective_journal_id,'correctedAt',v_corrected_at
  ));

  v_response := jsonb_build_object(
    'paymentId',v_payment.id,'correctionType',p_correction_type,'paymentStatus',v_new_status,'version',v_new_version,
    'correctiveJournalTransactionId',v_corrective_journal_id,'correctedAt',v_corrected_at
  );
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='payment',resource_id=v_payment.id,completed_at=now()
  where r.organization_id=v_payment.organization_id and r.actor_scope=v_actor_scope
    and r.route='ReverseOrCorrectPayment' and r.idempotency_key=trim(p_idempotency_key);
  return v_response;
end;
$$;

-- A reversed payment's receipt shows the whole amount taken back, credit included.
create or replace function public.get_payment_receipt(p_document_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  select jsonb_build_object(
    'documentId',pay.receipt_document_id,'paymentId',pay.id,'publicReference',pay.public_reference,
    'organizationName',o.display_name,'propertyName',p.name,'unitCode',u.unit_code,'householdName',h.display_name,
    'source',pay.payment_source,'amountMinor',pay.amount_minor,'currencyCode',pay.currency_code,'status',pay.status,
    'reconciliationStatus',pay.reconciliation_status,
    'unappliedMinor',private.payment_unapplied_minor(pay.organization_id,pay.id),'receivedAt',pay.received_at,'reason',pay.manual_reason,
    'externalReference',pay.manual_external_reference,'generatedAt',d.created_at,
    'allocations',coalesce((select jsonb_agg(jsonb_build_object(
      'chargeId',applied.id,'description',applied.description,'dueDate',applied.due_date,'amountMinor',applied.amount_minor
    ) order by applied.due_date,applied.id) from (
      select c.id,c.description,c.due_date,sum(pa.amount_minor) as amount_minor
      from public.payment_allocations pa join public.charges c on c.organization_id=pa.organization_id and c.id=pa.charge_id
      where pa.organization_id=pay.organization_id and pa.payment_id=pay.id and pa.reversed_at is null group by c.id
    ) applied),'[]'::jsonb),
    'postedAdjustments',coalesce((select jsonb_agg(jsonb_build_object(
      'kind',a.kind,'amountMinor',a.amount_minor,'currencyCode',a.currency_code,'effectiveOn',j.effective_date
    ) order by j.effective_date,j.posted_at,j.id)
    from (
      select 'refund'::text as kind,r.amount_minor,r.currency_code,r.corrective_journal_transaction_id as journal_id,
        'payment_refund'::text as source_type,r.id as source_id
      from public.payment_refunds r
      where r.organization_id=pay.organization_id and r.payment_id=pay.id and r.status='succeeded'
      union all
      select movement.kind,b.amount_minor,b.currency_code,movement.journal_id,'payment_dispute',b.id
      from public.payment_disputes b
      cross join lateral (values('bank_return',b.reversal_journal_transaction_id),
        ('bank_return_recovery',b.recovery_journal_transaction_id)) movement(kind,journal_id)
      where b.organization_id=pay.organization_id and b.payment_id=pay.id and b.dispute_kind='return'
    ) a join public.journal_transactions j on j.organization_id=pay.organization_id and j.id=a.journal_id
      and j.accounting_book_id=pay.accounting_book_id and j.currency_code=a.currency_code
      and j.source_type=a.source_type and j.source_id=a.source_id
    where pay.payment_source='provider' and a.currency_code=pay.currency_code),'[]'::jsonb)
    || coalesce((select jsonb_agg(jsonb_build_object(
      'kind',case j.transaction_type when 'return' then 'manual_payment_return' else 'manual_payment_reversal' end,
      'amountMinor',receivable.amount_minor,'currencyCode',j.currency_code,'effectiveOn',j.effective_date
    ) order by j.effective_date,j.posted_at,j.id)
    from public.journal_transactions j
    cross join lateral (
      select sum(e.debit_minor) as amount_minor
      from public.journal_entries e
      join public.ledger_accounts account on account.organization_id=e.organization_id
        and account.accounting_book_id=e.accounting_book_id and account.id=e.ledger_account_id
      where e.organization_id=pay.organization_id and e.accounting_book_id=pay.accounting_book_id
        and e.journal_transaction_id=j.id and e.property_id=t.property_id and e.unit_id=t.unit_id
        and e.tenancy_id=pay.tenancy_id and e.receivable_account_id=pay.receivable_account_id
        and account.account_code in ('1100','2010') and e.debit_minor>0
    ) receivable
    where pay.payment_source<>'provider' and j.organization_id=pay.organization_id
      and j.operating_entity_id=pay.operating_entity_id and j.accounting_book_id=pay.accounting_book_id
      and j.currency_code=pay.currency_code and j.source_type='payment_correction' and j.source_id=pay.id
      and j.transaction_type in ('return','reversal') and j.reversal_of_transaction_id=pay.journal_transaction_id
      and receivable.amount_minor>0),'[]'::jsonb)
  ) into v_result
  from public.payments pay join public.documents d on d.id=pay.receipt_document_id
  join public.organizations o on o.id=pay.organization_id join public.tenancies t on t.id=pay.tenancy_id
  join public.properties p on p.id=t.property_id join public.units u on u.id=t.unit_id join public.households h on h.id=t.household_id
  where pay.receipt_document_id=p_document_id
    and (private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage') or private.can_access_tenancy_finances(t.id,auth.uid()));
  if v_result is null then raise exception using errcode='P0002',message='RECEIPT_NOT_FOUND'; end if;
  return v_result;
end;
$$;

-- 3. Work orders: the actual cost can be entered at close -------------------------------------------------

create or replace function public.transition_work_order(
  p_work_order_id uuid,
  p_expected_version integer,
  p_transition text,
  p_reason text,
  p_scheduled_start timestamptz,
  p_scheduled_end timestamptz,
  p_actual_cost_minor bigint,
  p_completion_summary text,
  p_evidence_document_ids uuid[],
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_work_order public.work_orders%rowtype;
  v_evidence_ids uuid[] := coalesce(p_evidence_document_ids,array[]::uuid[]);
  v_evidence_required boolean;
  v_new_status public.work_order_status;
  v_approval_required boolean;
  v_approval_status text;
  v_approval_round integer;
  v_cost_for_review bigint;
  v_currency_code text;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_expected_version is null or p_expected_version<1 then
    raise exception using errcode='23514',message='INVALID_EXPECTED_VERSION';
  end if;
  if p_transition not in ('assign_in_house','accept','schedule','start','complete','close','cancel') then
    raise exception using errcode='23514',message='INVALID_TRANSITION';
  end if;

  select * into v_work_order from public.work_orders w where w.id=p_work_order_id for update;
  if not found then raise exception using errcode='P0002',message='WORK_ORDER_NOT_FOUND'; end if;
  if not private.has_property_access(v_work_order.property_id,'maintenance.manage') then
    -- A technician moves their own in-house job forward. Cancelling, closing, speaking for a vendor
    -- and entering a cost stay with whoever dispatches the work.
    if not private.can_work_maintenance_request(v_work_order.maintenance_request_id) then
      raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
    end if;
    if v_work_order.vendor_id is not null or p_actual_cost_minor is not null
      or p_transition not in ('assign_in_house','schedule','start','complete') then
      raise exception using errcode='42501',message='MAINTENANCE_ROLE_DENIED';
    end if;
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'workOrderId',p_work_order_id,'expectedVersion',p_expected_version,'transition',p_transition,'reason',p_reason,
    'scheduledStart',p_scheduled_start,'scheduledEnd',p_scheduled_end,'actualCostMinor',p_actual_cost_minor,
    'completionSummary',p_completion_summary,'evidenceDocumentIds',to_jsonb(v_evidence_ids)
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=v_work_order.organization_id and r.actor_user_id=v_actor_id
    and r.route='TransitionWorkOrder' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if v_work_order.status in ('closed','canceled') then raise exception using errcode='23514',message='WORK_ORDER_ALREADY_CLOSED'; end if;
  if v_work_order.version<>p_expected_version then raise exception using errcode='40001',message='WORK_ORDER_VERSION_CONFLICT'; end if;

  v_approval_required := v_work_order.owner_approval_required;
  v_approval_status := v_work_order.owner_approval_status;
  v_approval_round := v_work_order.owner_approval_round;
  v_currency_code := v_work_order.currency_code;

  if p_transition='assign_in_house' then
    if v_work_order.status<>'draft' or v_work_order.vendor_id is not null then
      raise exception using errcode='23514',message='IN_HOUSE_ASSIGNMENT_UNAVAILABLE';
    end if;
    v_new_status := 'accepted';
  elsif p_transition='accept' then
    if v_work_order.status<>'assigned' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    v_new_status := 'accepted';
  elsif p_transition='schedule' then
    if v_work_order.status<>'accepted' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    if p_scheduled_start is null or p_scheduled_end is null or p_scheduled_end<=p_scheduled_start then
      raise exception using errcode='23514',message='INVALID_SCHEDULE_WINDOW';
    end if;
    v_new_status := 'scheduled';
  elsif p_transition='start' then
    if v_work_order.status<>'scheduled' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    v_new_status := 'in_progress';
  elsif p_transition='complete' then
    if v_work_order.status<>'in_progress' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    if length(trim(coalesce(p_completion_summary,''))) not between 3 and 4000 then
      raise exception using errcode='23514',message='COMPLETION_SUMMARY_REQUIRED';
    end if;
    if cardinality(v_evidence_ids)>10 or cardinality(v_evidence_ids)<>(select count(distinct id) from unnest(v_evidence_ids) id) then
      raise exception using errcode='23514',message='INVALID_EVIDENCE';
    end if;
    select case when coalesce(o.settings->>'work_order_completion_evidence_required','true')='false' then false else true end
    into v_evidence_required from public.organizations o where o.id=v_work_order.organization_id;
    if v_evidence_required and cardinality(v_evidence_ids)=0 then
      raise exception using errcode='23514',message='COMPLETION_EVIDENCE_REQUIRED';
    end if;
    if cardinality(v_evidence_ids)>0 then
      perform 1 from public.documents d where d.id=any(v_evidence_ids) order by d.id for update;
      if cardinality(v_evidence_ids)<>(
        select count(distinct d.id)
        from public.documents d join public.document_versions dv on dv.document_id=d.id and dv.organization_id=d.organization_id
        where d.id=any(v_evidence_ids) and d.organization_id=v_work_order.organization_id
          and d.property_id=v_work_order.property_id and d.document_type='work_order_evidence' and d.status='active'
          and dv.upload_status='clean'
      ) then raise exception using errcode='23514',message='EVIDENCE_NOT_AVAILABLE'; end if;
    end if;
    if p_actual_cost_minor is not null and p_actual_cost_minor not between 0 and 9007199254740991 then
      raise exception using errcode='22023',message='INVALID_COST_AMOUNT';
    end if;
    if p_actual_cost_minor is not null then
      select b.functional_currency_code::text into v_currency_code
        from public.properties p join public.accounting_books b
          on b.id=p.accounting_book_id and b.organization_id=p.organization_id
       where p.id=v_work_order.property_id and p.organization_id=v_work_order.organization_id;
      if not found or (v_work_order.estimated_cost_minor is not null
        and v_work_order.currency_code is distinct from v_currency_code) then
        raise exception using errcode='23514',message='WORK_ORDER_COST_CURRENCY_MISMATCH';
      end if;
    end if;

    v_cost_for_review := coalesce(p_actual_cost_minor,v_work_order.actual_cost_minor,v_work_order.estimated_cost_minor);
    v_approval_required := v_approval_required or coalesce(
      v_cost_for_review>private.work_order_owner_threshold(v_work_order.organization_id),false
    );
    if v_approval_required then
      perform private.lock_authority_write('property_ownership',v_work_order.property_id);
      v_approval_status := private.work_order_cost_approval_state(v_work_order,v_cost_for_review,v_currency_code);
      if v_approval_status='uncovered' then
        v_approval_round := private.open_work_order_cost_approval_round(v_work_order,v_cost_for_review,
          case when v_cost_for_review is not null then v_currency_code end,v_actor_id,v_correlation_id);
        v_approval_status := 'pending';
      end if;
    end if;
    v_new_status := case when v_approval_required and v_approval_status is distinct from 'approved'
      then 'awaiting_approval' else 'completed' end;
  elsif p_transition='close' then
    if v_work_order.status<>'completed' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    -- Whoever closes the job may enter the cost a technician could not. It never replaces a recorded cost
    -- and never opens an owner approval: a cost above what the owner approved is refused here.
    if p_actual_cost_minor is not null then
      if v_work_order.actual_cost_minor is not null then
        raise exception using errcode='23514',message='ACTUAL_COST_ALREADY_RECORDED';
      end if;
      if p_actual_cost_minor not between 0 and 9007199254740991 then
        raise exception using errcode='22023',message='INVALID_COST_AMOUNT';
      end if;
      select b.functional_currency_code::text into v_currency_code
        from public.properties p join public.accounting_books b
          on b.id=p.accounting_book_id and b.organization_id=p.organization_id
       where p.id=v_work_order.property_id and p.organization_id=v_work_order.organization_id;
      if not found or (v_work_order.estimated_cost_minor is not null
        and v_work_order.currency_code is distinct from v_currency_code) then
        raise exception using errcode='23514',message='WORK_ORDER_COST_CURRENCY_MISMATCH';
      end if;
      if v_work_order.owner_approval_required
        or coalesce(p_actual_cost_minor>private.work_order_owner_threshold(v_work_order.organization_id),false) then
        perform private.lock_authority_write('property_ownership',v_work_order.property_id);
        if private.work_order_cost_approval_state(v_work_order,p_actual_cost_minor,v_currency_code) is distinct from 'approved' then
          raise exception using errcode='23514',message='ACTUAL_COST_NEEDS_APPROVAL';
        end if;
      end if;
    end if;
    v_new_status := 'closed';
  elsif p_transition='cancel' then
    if v_work_order.status not in ('draft','assigned','accepted','scheduled','in_progress','awaiting_approval') then
      raise exception using errcode='23514',message='INVALID_TRANSITION';
    end if;
    if length(trim(coalesce(p_reason,''))) not between 3 and 1000 then raise exception using errcode='23514',message='CANCEL_REASON_REQUIRED'; end if;
    v_new_status := 'canceled';
    v_approval_status := null;
    update public.owner_approval_requests set status='canceled',version=version+1
      where work_order_id=v_work_order.id and status='pending';
  end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (v_work_order.organization_id,v_actor_id,'TransitionWorkOrder',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  update public.work_orders set
    status=v_new_status,
    version=version+1,
    owner_approval_required=v_approval_required,
    owner_approval_status=v_approval_status,
    owner_approval_round=v_approval_round,
    currency_code=v_currency_code,
    scheduled_start=case when p_transition='schedule' then p_scheduled_start else scheduled_start end,
    scheduled_end=case when p_transition='schedule' then p_scheduled_end else scheduled_end end,
    started_at=case when p_transition='start' then now() else started_at end,
    completed_at=case when p_transition='complete' and v_new_status='completed' then now() else completed_at end,
    completion_summary=case when p_transition='complete' then trim(p_completion_summary) else completion_summary end,
    actual_cost_minor=case when p_transition in ('complete','close') then coalesce(p_actual_cost_minor,actual_cost_minor) else actual_cost_minor end,
    canceled_reason=case when p_transition='cancel' then trim(p_reason) else canceled_reason end
  where id=p_work_order_id;

  if p_transition='complete' and cardinality(v_evidence_ids)>0 then
    insert into private.work_order_evidence(organization_id,work_order_id,document_id)
    select v_work_order.organization_id,p_work_order_id,id from unnest(v_evidence_ids) id
    on conflict do nothing;
  end if;

  update public.maintenance_requests set
    status=(case v_new_status
      when 'accepted' then 'triaged'::public.maintenance_status
      when 'scheduled' then 'scheduled'::public.maintenance_status
      when 'in_progress' then 'in_progress'::public.maintenance_status
      when 'awaiting_approval' then 'awaiting_approval'::public.maintenance_status
      when 'completed' then 'completed'::public.maintenance_status
      when 'closed' then 'closed'::public.maintenance_status
      when 'canceled' then 'canceled'::public.maintenance_status
      else status end),
    closed_at=case when v_new_status in ('closed','canceled') then now() else closed_at end
  where id=v_work_order.maintenance_request_id;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
  values (v_work_order.organization_id,v_actor_id,'user','work_order.status_changed','work_order',p_work_order_id,v_correlation_id,
    jsonb_build_object('status',v_work_order.status),jsonb_build_object('status',v_new_status,'transition',p_transition,
      'ownerApprovalStatus',v_approval_status,'ownerApprovalRound',v_approval_round));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (v_work_order.organization_id,'work_order.status_changed','work_order',p_work_order_id,v_correlation_id,
    jsonb_build_object('workOrderId',p_work_order_id,'from',v_work_order.status,'to',v_new_status,'actorType','user'));
  if v_new_status='completed' then
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (v_work_order.organization_id,'work_order.completed','work_order',p_work_order_id,v_correlation_id,
      jsonb_build_object('workOrderId',p_work_order_id,'maintenanceRequestId',v_work_order.maintenance_request_id));
  end if;

  v_response := jsonb_build_object('workOrderId',p_work_order_id,'status',v_new_status,'version',v_work_order.version+1);
  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='work_order',resource_id=p_work_order_id,completed_at=now()
  where r.organization_id=v_work_order.organization_id and r.actor_user_id=v_actor_id
    and r.route='TransitionWorkOrder' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;

-- 4. Owner approval email: cancel what has not gone out once the owner answers -------------------------
create or replace function private.cancel_decided_owner_approval_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.notification_jobs j set status='canceled',last_error='APPROVAL_DECIDED'
  where j.organization_id=new.organization_id and j.template_code='owner_approval_requested'
    and j.status in ('queued','failed') and j.payload->>'approvalId'=new.id::text;
  return null;
end;
$$;
revoke all on function private.cancel_decided_owner_approval_email() from public,anon,authenticated,service_role;

create trigger owner_approval_decided_cancel_email
  after update of status on public.owner_approval_requests
  for each row when (old.status='pending' and new.status<>'pending')
  execute function private.cancel_decided_owner_approval_email();

-- Requests already answered whose email is still waiting to go out.
update private.notification_jobs j set status='canceled',last_error='APPROVAL_DECIDED'
from public.owner_approval_requests a
where j.template_code='owner_approval_requested' and j.status in ('queued','failed')
  and a.organization_id=j.organization_id and a.id::text=j.payload->>'approvalId' and a.status<>'pending';

commit;
