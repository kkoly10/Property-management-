begin;

-- publish_announcement writes one announcement_deliveries row per recipient who exists at that moment, and the
-- resident and owner portals read only those rows. A renter invited a week after "Pool closed for repairs"
-- therefore never saw it, while every neighbour did. When a resident or owner relationship becomes active,
-- this trigger gives that person the announcements published in the last 90 days that the publish query would
-- have reached them with, using the same audience rules:
--   residents: 'organization_residents' in the workspace, or 'property_residents' for the property of a
--   current household membership in a scheduled, active, notice or move-out tenancy;
--   owners: 'owners' for a property where the owner entity holds a current ownership interest.
-- 'selected_tenancies' announcements are not backfilled: the selection is not stored, and it named tenancies
-- rather than buildings. The rows are in-app receipts dated when this person received them; no notification
-- job is queued, so nobody is emailed or pinged about old news. on conflict keeps it idempotent, so a
-- revoked relationship that is reactivated gains only what it is missing.
create function private.deliver_recent_announcements_to_new_recipient()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.status<>'active' or new.relationship_type not in ('resident_person','owner_entity')
    or (tg_op='UPDATE' and old.status='active') then
    return new;
  end if;
  insert into public.announcement_deliveries(
    organization_id,announcement_id,recipient_user_id,recipient_relationship_type,recipient_relationship_id,
    delivery_status,delivered_at
  )
  select distinct a.organization_id,a.id,new.user_id,new.relationship_type,new.relationship_id,'delivered',statement_timestamp()
  from public.announcements a
  where a.organization_id=new.organization_id and a.status='published'
    and a.published_at>=statement_timestamp()-interval '90 days'
    and (
      (new.relationship_type='resident_person' and a.audience_type in ('organization_residents','property_residents')
        and exists (
          select 1 from public.household_members hm
          join public.tenancies t on t.organization_id=hm.organization_id and t.household_id=hm.household_id
            and t.status in ('scheduled','active','notice_given','move_out_in_progress')
          where hm.organization_id=new.organization_id and hm.person_id=new.relationship_id
            and hm.starts_on<=current_date and (hm.ends_on is null or hm.ends_on>=current_date)
            and (a.audience_type='organization_residents' or t.property_id=a.property_id)
        ))
      or (new.relationship_type='owner_entity' and a.audience_type='owners'
        and exists (
          select 1 from public.ownership_interests oi
          where oi.organization_id=new.organization_id and oi.owner_entity_id=new.relationship_id
            and oi.property_id=a.property_id and oi.effective_from<=current_date
            and (oi.effective_to is null or oi.effective_to>=current_date)
        ))
    )
  on conflict (announcement_id,recipient_user_id,recipient_relationship_type,recipient_relationship_id) do nothing;
  return new;
end;
$$;
revoke all on function private.deliver_recent_announcements_to_new_recipient() from public,anon,authenticated,service_role;

create trigger deliver_recent_announcements_to_new_recipient
after insert or update of status on public.user_relationships
for each row execute function private.deliver_recent_announcements_to_new_recipient();

commit;
