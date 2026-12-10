begin;

create function public.get_participant_rental_agreement_page(p_after_agreement_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_after_issued_at timestamptz;
  v_page_size constant integer := 20;
begin
  if not private.is_agreement_actor_verified(v_actor) then
    raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN';
  end if;

  if p_after_agreement_id is not null then
    select a.issued_at into v_after_issued_at
    from private.rental_agreement_signers s join private.rental_agreements a on a.id=s.agreement_id
    where s.user_id=v_actor and a.id=p_after_agreement_id;
    if not found then
      raise exception using errcode='P0002',message='AGREEMENT_QUEUE_CURSOR_UNAVAILABLE';
    end if;
  end if;

  return (
    with candidates as (
      select a as envelope,a.issued_at,a.id
      from private.rental_agreement_signers s join private.rental_agreements a on a.id=s.agreement_id
      where s.user_id=v_actor and (p_after_agreement_id is null
        or a.issued_at<v_after_issued_at or (a.issued_at=v_after_issued_at and a.id>p_after_agreement_id))
      order by a.issued_at desc,a.id limit v_page_size+1
    ), page as (
      select * from candidates order by issued_at desc,id limit v_page_size
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(private.rental_agreement_summary(envelope) order by issued_at desc,id) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>v_page_size
        then (select id from page order by issued_at,id desc limit 1) end)
  );
end;
$$;

revoke all on function public.get_participant_rental_agreement_page(uuid) from public,anon,service_role;
grant execute on function public.get_participant_rental_agreement_page(uuid) to authenticated;

commit;
