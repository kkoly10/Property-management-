begin;

-- Keep the participant inbox and its named signer access on the existing RPC.
create function public.get_operator_rental_agreement_page(
  p_organization_id uuid, p_view text default 'open', p_after_agreement_id uuid default null
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_checked_at timestamptz := statement_timestamp();
  v_page_size constant integer := 20;
  v_after_issued_at timestamptz;
begin
  if not private.is_agreement_actor_verified(v_actor) then
    raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('open','history') then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_QUEUE_VIEW';
  end if;

  -- An authorized anchor remains usable when it expires or a signature closes it.
  if p_after_agreement_id is not null then
    select a.issued_at into v_after_issued_at
    from private.rental_agreements a
    where a.id=p_after_agreement_id and a.organization_id=p_organization_id
      and private.can_manage_rental_agreement(a.organization_id,a.property_id);
    if not found then
      raise exception using errcode='P0002',message='AGREEMENT_QUEUE_CURSOR_UNAVAILABLE';
    end if;
  end if;

  return (
    with authorized_properties as materialized (
      select p.id from public.properties p
      where p.organization_id=p_organization_id
        and private.can_manage_rental_agreement(p_organization_id,p.id)
    ), scoped as not materialized (
      select a as envelope,a.issued_at,a.id,a.status='open' and a.expires_at>v_checked_at as is_open
      from private.rental_agreements a join authorized_properties p on p.id=a.property_id
      where a.organization_id=p_organization_id
    ), totals as (
      select count(*) filter (where is_open) as open_total,count(*) filter (where not is_open) as history_total
      from scoped
    ), candidates as materialized (
      select envelope,issued_at,id from scoped
      where is_open=(p_view='open') and (p_after_agreement_id is null
        or issued_at<v_after_issued_at or (issued_at=v_after_issued_at and id>p_after_agreement_id))
      order by issued_at desc,id limit v_page_size+1
    ), page as materialized (
      select envelope,issued_at,id from candidates order by issued_at desc,id limit v_page_size
    )
    select jsonb_build_object('organizationId',p_organization_id,'view',p_view,
      'openTotal',totals.open_total,'historyTotal',totals.history_total,
      'items',coalesce((select jsonb_agg(private.rental_agreement_summary(envelope) order by issued_at desc,id) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>v_page_size
        then (select id from page order by issued_at,id desc limit 1) end)
    from totals
  );
end;
$$;
revoke all on function public.get_operator_rental_agreement_page(uuid,text,uuid) from public,anon,service_role;
grant execute on function public.get_operator_rental_agreement_page(uuid,text,uuid) to authenticated;

commit;
