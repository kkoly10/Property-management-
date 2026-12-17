begin;

-- Project the parent ID for the existing exact, authenticated download route.
-- CREATE OR REPLACE preserves the source reader's grants.
create or replace function public.get_rental_application_agreement_sources(p_organization_id uuid,p_application_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_setup private.homeowner_lease_setups%rowtype;
  v_unit public.units%rowtype;
  v_property public.properties%rowtype;
begin
  perform private.enter_organization_context(p_organization_id);
  v_setup:=private.require_application_signing_setup(p_organization_id,p_application_id);
  select u.* into strict v_unit from public.units u where u.organization_id=p_organization_id and u.id=v_setup.unit_id;
  select p.* into strict v_property from public.properties p where p.organization_id=p_organization_id and p.id=v_unit.property_id;
  return jsonb_build_object(
    'unit',jsonb_build_object('id',v_unit.id,'code',v_unit.unit_code,'propertyId',v_property.id,'property',v_property.name),
    'documents',coalesce((
      select jsonb_agg(jsonb_build_object('id',v.id,'documentId',d.id,'propertyId',d.property_id,'unitId',d.unit_id,'title',d.title,
        'version',v.version_number,'filename',v.original_filename) order by d.title,d.id)
      from public.documents d
      cross join lateral (
        select x.* from public.document_versions x where x.organization_id=d.organization_id and x.document_id=d.id
        order by x.version_number desc limit 1
      ) v
      where d.organization_id=p_organization_id and d.property_id=v_property.id
        and (d.unit_id is null or d.unit_id=v_unit.id) and d.document_type='rental_agreement_source'
        and d.status='active' and d.tenancy_id is null and v.upload_status='clean'
        and v.storage_bucket='private-documents' and v.mime_type='application/pdf'
    ),'[]'::jsonb)
  );
end;
$$;

commit;
