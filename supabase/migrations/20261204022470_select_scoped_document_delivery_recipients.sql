begin;

create function public.get_scoped_document_delivery_recipients(p_organization_id uuid,p_document_version_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  return (
    with target as (
      select d.organization_id,d.property_id,d.unit_id,d.tenancy_id
      from public.document_versions v
      join public.documents d on d.organization_id=v.organization_id and d.id=v.document_id
      where v.organization_id=p_organization_id and v.id=p_document_version_id and v.upload_status='clean'
        and d.property_id is not null and d.document_type<>'rental_listing_photo'
        and private.has_property_access(d.property_id,'documents.manage')
        and (d.tenancy_id is null or exists (
          select 1 from public.tenancies t
          where t.organization_id=d.organization_id and t.id=d.tenancy_id and t.property_id=d.property_id
            and (d.unit_id is null or d.unit_id=t.unit_id)
        ))
    ), relationship_choices as (
      select distinct 'resident_person'::text as relationship_type,p.id as relationship_id,
        trim(concat_ws(' ',p.first_name,p.last_name)) as label,'Resident'::text as kind
      from target d
      join public.tenancies t on t.organization_id=d.organization_id and t.property_id=d.property_id
        and (d.unit_id is null or t.unit_id=d.unit_id) and (d.tenancy_id is null or t.id=d.tenancy_id)
      join public.household_members m on m.organization_id=t.organization_id and m.household_id=t.household_id
        and m.starts_on<=current_date and (m.ends_on is null or m.ends_on>=current_date)
      join public.people p on p.organization_id=m.organization_id and p.id=m.person_id and p.archived_at is null
      where t.status in ('scheduled','active','notice_given','move_out_in_progress')
        and (private.has_property_access(d.property_id,'resident.read') or private.has_property_access(d.property_id,'resident.manage'))
      union all
      select distinct 'owner_entity',o.id,o.display_name,'Owner'
      from target d
      join public.ownership_interests i on i.organization_id=d.organization_id and i.property_id=d.property_id
        and i.effective_from<=current_date and (i.effective_to is null or i.effective_to>=current_date)
      join public.owner_entities o on o.organization_id=i.organization_id and o.id=i.owner_entity_id and o.status='active'
      where private.has_property_access(d.property_id,'owner.read') or private.has_property_access(d.property_id,'owner.manage')
    ), active_choices as (
      select c.relationship_type,c.relationship_id,c.label,c.kind,bool_and(nullif(trim(u.email::text),'') is not null) as has_email
      from relationship_choices c
      join public.user_relationships r on r.organization_id=p_organization_id and r.relationship_type=c.relationship_type
        and r.relationship_id=c.relationship_id and r.status='active'
      join auth.users u on u.id=r.user_id
      group by c.relationship_type,c.relationship_id,c.label,c.kind
    )
    select coalesce(jsonb_agg(jsonb_build_object('relationshipType',relationship_type,'relationshipId',relationship_id,
      'label',label,'kind',kind,'hasEmail',has_email) order by label,relationship_type,relationship_id),'[]'::jsonb)
    from active_choices
  );
end;
$$;
revoke all on function public.get_scoped_document_delivery_recipients(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_scoped_document_delivery_recipients(uuid,uuid) to authenticated;

commit;
