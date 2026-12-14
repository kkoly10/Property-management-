begin;

create index announcement_deliveries_recipient_page_idx
  on public.announcement_deliveries(recipient_user_id,recipient_relationship_type,announcement_id,id);

create function private.recipient_announcement_record(p_delivery_id uuid,p_relationship_type text,p_include_body boolean)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'announcementId',a.id,'deliveryId',d.id,'propertyId',a.property_id,'propertyName',p.name,
    'title',a.title,'locale',a.locale,'audienceType',a.audience_type,'deliveryStatus',d.delivery_status,
    'deliveredAt',d.delivered_at,'publishedAt',a.published_at
  ) || case when p_include_body then jsonb_build_object('bodyText',a.body_text) else '{}'::jsonb end
  from public.announcement_deliveries d
  join public.announcements a on a.organization_id=d.organization_id and a.id=d.announcement_id and a.status='published'
  left join public.properties p on p.organization_id=a.organization_id and p.id=a.property_id
  where d.id=p_delivery_id and d.recipient_user_id=(select auth.uid())
    and d.recipient_relationship_type=p_relationship_type;
$$;
revoke all on function private.recipient_announcement_record(uuid,text,boolean)
  from public,anon,authenticated,service_role;

create function public.get_recipient_announcement_page(
  p_relationship_type text,p_after_delivery_id uuid,p_limit integer,p_include_body boolean
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if p_relationship_type is null or p_relationship_type not in ('resident_person','owner_entity')
    or p_limit is null or p_limit not between 1 and 25 or p_include_body is null then
    raise exception using errcode='22023',message='INVALID_RECIPIENT_ANNOUNCEMENT_PAGE';
  end if;

  -- PublishAnnouncement records the exact recipient and person or owner entity
  -- at dispatch. Preserve that receipt after relationship changes while keeping portals distinct.
  return (
    with scoped as not materialized (
      select d.id,a.id as announcement_id,coalesce(a.published_at,'-infinity'::timestamptz) as sort_at
      from public.announcement_deliveries d
      join public.announcements a on a.organization_id=d.organization_id and a.id=d.announcement_id
      where d.recipient_user_id=(select auth.uid())
        and d.recipient_relationship_type=p_relationship_type and a.status='published'
    ), anchor as (
      select id,announcement_id,sort_at from scoped where id=p_after_delivery_id
    ), candidates as (
      select s.* from scoped s
      where p_after_delivery_id is null or exists (
        select 1 from anchor a where s.sort_at<a.sort_at
          or (s.sort_at=a.sort_at and (s.announcement_id,s.id)>(a.announcement_id,a.id))
      )
      order by s.sort_at desc,s.announcement_id,s.id limit p_limit+1
    ), page as (
      select * from candidates order by sort_at desc,announcement_id,id limit p_limit
    )
    select jsonb_build_object(
      'total',(select count(*) from scoped),
      'items',coalesce((select jsonb_agg(private.recipient_announcement_record(page.id,p_relationship_type,p_include_body)
        order by page.sort_at desc,page.announcement_id,page.id) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>p_limit then (
        select id from page order by sort_at asc,announcement_id desc,id desc limit 1
      ) end,
      'invalidCursor',p_after_delivery_id is not null and not exists(select 1 from anchor)
    )
  );
end;
$$;
revoke all on function public.get_recipient_announcement_page(text,uuid,integer,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.get_recipient_announcement_page(text,uuid,integer,boolean) to authenticated;

create function public.get_recipient_announcement_detail(p_relationship_type text,p_delivery_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.recipient_announcement_record(p_delivery_id,p_relationship_type,true);
$$;
revoke all on function public.get_recipient_announcement_detail(text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_recipient_announcement_detail(text,uuid) to authenticated;

commit;
