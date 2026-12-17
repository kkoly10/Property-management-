begin;

create function private.rental_conversation_history(
  p_org uuid,p_kind text,p_case_id uuid,p_before_id uuid
)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  v_before_at timestamptz;
begin
  select m.created_at into v_before_at
  from private.rental_prospect_messages m
  where m.organization_id=p_org and m.case_kind=p_kind and m.case_id=p_case_id and m.id=p_before_id;
  if not found then return null; end if;

  return (
    with matching as (
      select m.id,m.created_at,m.author_key,m.body from private.rental_prospect_messages m
      where m.organization_id=p_org and m.case_kind=p_kind and m.case_id=p_case_id
        and (m.created_at,m.id)<(v_before_at,p_before_id)
      order by m.created_at desc,m.id desc
      limit 41
    ), page as (
      select * from matching order by created_at desc,id desc limit 40
    )
    select jsonb_build_object(
      'messages',coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',id,'author',case when author_key='renter' then 'renter' else 'landlord' end,
          'body',body,'createdAt',created_at
        ) order by created_at,id) from page
      ),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>40
        then (select id from page order by created_at,id limit 1) end
    )
  );
end;
$$;
revoke all on function private.rental_conversation_history(uuid,text,uuid,uuid) from public,anon,authenticated,service_role;

create function public.get_operator_rental_conversation_history(
  p_org uuid,p_kind text,p_case_id uuid,p_before_id uuid
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_property_id uuid;
begin
  perform private.enter_organization_context(p_org);
  select c.property_id into v_property_id
  from private.rental_prospect_case(p_kind,p_case_id) c where c.organization_id=p_org;
  if not found or not (private.has_property_access(v_property_id,'lease.manage')
    or private.has_property_access(v_property_id,'property.manage')) then
    raise exception using errcode='42501',message='RENTAL_CONVERSATION_DENIED';
  end if;
  return private.rental_conversation_history(p_org,p_kind,p_case_id,p_before_id);
end;
$$;
revoke all on function public.get_operator_rental_conversation_history(uuid,text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_rental_conversation_history(uuid,text,uuid,uuid) to authenticated;

create function public.get_rental_prospect_conversation_history(
  p_session text,p_expected_reference text,p_before_id uuid
)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.rental_conversation_history(a.organization_id,a.case_kind,a.case_id,p_before_id)
  from private.rental_prospect_access a
  cross join lateral private.rental_prospect_case(a.case_kind,a.case_id) c
  where p_session ~ '^[a-f0-9]{64}$' and a.session_hash=encode(sha256(convert_to(p_session,'UTF8')),'hex')
    and a.session_expires_at>now() and c.organization_id=a.organization_id and c.reference=p_expected_reference
$$;
revoke all on function public.get_rental_prospect_conversation_history(text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_rental_prospect_conversation_history(text,text,uuid) to service_role;

commit;
