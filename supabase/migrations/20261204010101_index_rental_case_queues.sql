begin;
create index rental_inquiries_queue_idx
  on public.rental_inquiries(organization_id,unit_id,created_at desc,id desc)
  where status in ('open','closed');
create index rental_tour_requests_queue_idx
  on public.rental_tour_requests(organization_id,unit_id,created_at desc,id desc)
  where status in ('requested','confirmed');
create index rental_applications_queue_idx
  on public.rental_applications(organization_id,unit_id,created_at desc,id desc)
  where status in ('submitted','lease_preparation','withdrawn','closed','converted');

create function public.get_rental_application_evidence_page(
  p_organization_id uuid,p_unit_id uuid,p_application_ids uuid[]
)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if p_application_ids is null or cardinality(p_application_ids) not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_EVIDENCE_PAGE';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'applicationId',e.application_id,
      'status',e.status,
      'reviewer',e.reviewer_user_id=(select auth.uid()) and p.enabled and p.approved_at<=now()
        and private.has_property_access(e.property_id,'lease.manage')
    )),'[]'::jsonb)
    from private.rental_application_evidence_packets e
    join public.rental_applications a on a.id=e.application_id and a.organization_id=e.organization_id
    join private.rental_application_evidence_policies p on p.id=e.policy_id and p.organization_id=e.organization_id
    where a.organization_id=p_organization_id and a.unit_id=p_unit_id and a.verified_at is not null
      and a.id=any(p_application_ids)
      and (a.status in ('submitted','lease_preparation') or (a.status='closed' and e.status='declined'))
      and (private.has_property_access(e.property_id,'lease.manage')
        or private.has_property_access(e.property_id,'property.manage'))
  );
end;
$$;
revoke all on function public.get_rental_application_evidence_page(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.get_rental_application_evidence_page(uuid,uuid,uuid[]) to authenticated;
commit;
