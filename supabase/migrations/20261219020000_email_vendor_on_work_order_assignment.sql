begin;

-- An outside vendor has no account and no portal, so until now assigning them a work order told them
-- nothing: the dispatcher had to phone or text the job across. The command already writes
-- `work_order.assigned` whenever a work order is created for a vendor; this turns that event into one
-- email to the vendor's contact address. See docs/implementation/PIPELINE_MAP.md.
--
-- The message carries what a tradesperson needs to turn up: who is asking, the reference, the scope,
-- the address and unit, and the visit window if one was set. It carries nothing about the resident,
-- the estimate or the owner. A vendor without an email address on file gets nothing, as before.

create function private.queue_vendor_assignment_email()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_address,payload,idempotency_key)
  select w.organization_id,'work_order_vendor_assigned',o.default_locale,'email',btrim(v.email::text),
    jsonb_build_object(
      'organizationName',o.display_name,'publicReference',w.public_reference,'scope',w.scope,
      'propertyName',p.name,'unitCode',u.unit_code,
      'address',concat_ws(', ',nullif(btrim(p.address_line1),''),nullif(btrim(coalesce(p.address_line2,'')),''),
        nullif(btrim(coalesce(p.locality,'')),''),nullif(btrim(coalesce(p.subdivision_code,'')),''),
        nullif(btrim(coalesce(p.postal_code,'')),'')),
      'scheduledStart',w.scheduled_start,'scheduledEnd',w.scheduled_end,'timeZone',p.time_zone),
    'work-order-vendor:'||w.id::text||':'||v.id::text
  from public.work_orders w
  join public.vendors v on v.organization_id=w.organization_id and v.id=w.vendor_id
    and v.status='active' and nullif(btrim(v.email::text),'') is not null
  join public.organizations o on o.id=w.organization_id
  join public.properties p on p.organization_id=w.organization_id and p.id=w.property_id
  left join public.units u on u.organization_id=w.organization_id and u.id=w.unit_id
  where w.organization_id=new.organization_id and w.id=new.aggregate_id
    and w.vendor_id::text=new.payload->>'vendorId' and w.status='assigned'
  on conflict(channel,idempotency_key) do nothing;
  return new;
end;
$$;
revoke all on function private.queue_vendor_assignment_email() from public,anon,authenticated,service_role;

create trigger queue_vendor_assignment_email after insert on private.outbox_events
  for each row when (new.event_type='work_order.assigned')
  execute function private.queue_vendor_assignment_email();

commit;
