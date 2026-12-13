begin;

create index conversations_operator_inbox_page_idx on public.conversations
  (organization_id,updated_at desc,id asc) where status<>'archived';

-- Keep the legacy conversation authority and sort. Select exact thread IDs
-- before projecting conversation context or reading the latest message.
create function public.get_operator_conversation_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_after_updated_at timestamptz
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_status text := case p_view when 'open' then 'open' when 'history' then 'closed' end;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('all','open','history') then
    raise exception using errcode='22023',message='INVALID_CONVERSATION_PAGE';
  end if;
  if (p_after_id is null)<>(p_after_updated_at is null) or (p_after_id is not null and not exists (
    select 1 from public.conversations c
    where c.organization_id=p_organization_id and c.id=p_after_id and c.updated_at=p_after_updated_at
      and c.status<>'archived' and (v_status is null or c.status=v_status) and private.can_access_conversation(c.id)
  )) then
    raise exception using errcode='22023',message='INVALID_CONVERSATION_CURSOR';
  end if;

  return (
    with scoped as not materialized (
      select c.id,c.updated_at,c.status from public.conversations c
      where c.organization_id=p_organization_id and c.status<>'archived' and private.can_access_conversation(c.id)
    ), candidates as (
      select s.id,s.updated_at from scoped s
      where (v_status is null or s.status=v_status)
        and (p_after_id is null or s.updated_at<p_after_updated_at or (s.updated_at=p_after_updated_at and s.id>p_after_id))
      order by s.updated_at desc,s.id asc limit 31
    ), page as (
      select id,updated_at from candidates order by updated_at desc,id asc limit 30
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object('all',count(*),'open',count(*) filter (where status='open'),
        'history',count(*) filter (where status='closed')) from scoped),
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'conversationId',c.id,'conversationType',c.conversation_type,'subject',coalesce(c.subject,'Conversation'),
        'status',c.status,'version',c.version,'propertyId',c.property_id,'propertyName',p.name,
        'tenancyId',c.tenancy_id,'ownerEntityId',c.owner_entity_id,
        'audienceLabel',case when private.is_conversation_operator(c.id) then
          case c.conversation_type when 'operator_resident' then coalesce(h.display_name,'Resident household')
            when 'operator_owner' then coalesce(oe.display_name,'Owner') else 'Support participant' end
          else 'Property management' end,
        'latestMessage',case when latest.id is null then null else jsonb_build_object(
          'messageId',latest.id,'senderType',latest.sender_type,'bodyText',latest.body_text,'sentAt',latest.sent_at,
          'isMine',latest.sender_user_id=(select auth.uid())) end,
        'updatedAt',c.updated_at
      ) order by page.updated_at desc,page.id asc)
      from page join public.conversations c on c.organization_id=p_organization_id and c.id=page.id
      left join public.properties p on p.organization_id=c.organization_id and p.id=c.property_id
      left join public.tenancies t on t.organization_id=c.organization_id and t.id=c.tenancy_id
      left join public.households h on h.organization_id=t.organization_id and h.id=t.household_id
      left join public.owner_entities oe on oe.organization_id=c.organization_id and oe.id=c.owner_entity_id
      left join lateral (
        select m.id,m.sender_user_id,m.sender_type,m.body_text,m.sent_at
        from public.messages m where m.organization_id=c.organization_id and m.conversation_id=c.id and m.status='sent'
        order by m.sent_at desc,m.id desc limit 1
      ) latest on true),'[]'::jsonb),
      'nextCursor',case when (select count(*) from candidates)>30 then (
        select jsonb_build_object('conversationId',id,'updatedAt',updated_at)
        from page order by updated_at asc,id desc limit 1
      ) end
    )
  );
end;
$$;

revoke all on function public.get_operator_conversation_page(uuid,text,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_conversation_page(uuid,text,uuid,timestamptz) to authenticated;

commit;
