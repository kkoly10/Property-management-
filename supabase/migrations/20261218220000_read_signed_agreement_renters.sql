begin;

-- Recording the tenancy for an executed standalone agreement requires the household's financially
-- responsible members to carry exactly the renters' signing addresses (private.link_filed_agreement_to_tenancy
-- raises AGREEMENT_HOUSEHOLD_MISMATCH otherwise), yet the setup form started empty and the landlord retyped
-- each renter. This read gives tenancy setup the signed renters to start from: the name each one signed
-- with and the address they signed from, in signing order. It names renters only once the agreement is
-- executed. With a workspace given, private.agreement_visible_to_actor already requires documents.manage
-- on the agreement's property (private.can_manage_rental_agreement), so signers and other staff get
-- AGREEMENT_FORBIDDEN.
create function public.get_rental_agreement_lessees(p_organization_id uuid,p_agreement_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_agreement private.rental_agreements%rowtype;
begin
  if p_organization_id is null then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;
  v_agreement := private.agreement_visible_to_actor(p_agreement_id,p_organization_id);
  return jsonb_build_object('agreementId',v_agreement.id,'propertyId',v_agreement.property_id,'unitId',v_agreement.unit_id,
    'sourceVersionId',v_agreement.source_version_id,'status',v_agreement.status,
    'lessees',coalesce((
      select jsonb_agg(jsonb_build_object('name',sig.signed_name,'email',s.email_at_issue) order by sig.signed_at,s.participant_id)
      from private.rental_agreement_signers s
      join private.rental_agreement_signatures sig on sig.agreement_id=s.agreement_id and sig.user_id=s.user_id
      where s.agreement_id=v_agreement.id and s.capacity='lessee' and v_agreement.status='executed'
    ),'[]'::jsonb));
end;
$$;
revoke all on function public.get_rental_agreement_lessees(uuid,uuid) from public,anon;
grant execute on function public.get_rental_agreement_lessees(uuid,uuid) to authenticated;

commit;
