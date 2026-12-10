begin;

-- Inbox links come from addressed, canonical message notices. Job state and
-- provider delivery are independent of whether an authorized viewer opens a link.
create index conversation_notification_recipient_page_idx
  on private.notification_jobs(recipient_user_id,created_at desc,id desc)
  where channel='in_app' and template_code='conversation_message_received' and status<>'canceled';

create function public.get_conversation_notification_page(
  p_audience text,p_organization_id uuid,p_after_id uuid,p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null then
    raise exception using errcode='42501',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_audience is null or p_audience not in ('operator','resident','owner')
    or (p_audience='operator')<>(p_organization_id is not null)
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_CONVERSATION_NOTIFICATION_PAGE';
  end if;
  if p_audience='operator' then
    perform private.enter_organization_context(p_organization_id);
  end if;

  return (
    with scoped as materialized (
      select j.id,j.created_at,c.id as conversation_id,m.id as message_id,
        coalesce(c.subject,'Conversation') as subject,p.name as property_name
      from private.notification_jobs j
      join public.messages m on m.organization_id=j.organization_id and m.id=case
        when pg_input_is_valid(j.payload->>'messageId','uuid') then (j.payload->>'messageId')::uuid end
      join public.conversations c on c.organization_id=m.organization_id and c.id=m.conversation_id
        and c.id::text=j.payload->>'conversationId'
      left join public.properties p on p.organization_id=c.organization_id and p.id=c.property_id
      where j.recipient_user_id=v_actor and j.channel='in_app' and j.template_code='conversation_message_received'
        and j.status<>'canceled' and c.status<>'archived' and m.status='sent'
        and case p_audience
          when 'operator' then c.organization_id=p_organization_id and private.is_conversation_operator(c.id)
          when 'resident' then c.conversation_type='operator_resident' and private.is_conversation_participant(c.id)
          when 'owner' then c.conversation_type='operator_owner' and private.is_conversation_participant(c.id)
        end
    ), anchor as (
      select created_at,id from scoped where id=p_after_id
    ), candidates as (
      select * from scoped where p_after_id is null or (created_at,id)<(select created_at,id from anchor)
      order by created_at desc,id desc limit p_limit+1
    ), page as (
      select * from candidates order by created_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'id',id,'createdAt',created_at,'conversationId',conversation_id,'messageId',message_id,'subject',subject,'propertyName',property_name
      ) order by created_at desc,id desc) from page),'[]'::jsonb),
      'total',case when p_after_id is null or exists(select 1 from anchor) then (select count(*) from scoped) end,
      'nextId',case when (select count(*) from candidates)>p_limit then
        (select id from page order by created_at,id limit 1) end,
      'invalidCursor',p_after_id is not null and not exists(select 1 from anchor)
    )
  );
end;
$$;

revoke all on function public.get_conversation_notification_page(text,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_conversation_notification_page(text,uuid,uuid,integer) to authenticated;

commit;
