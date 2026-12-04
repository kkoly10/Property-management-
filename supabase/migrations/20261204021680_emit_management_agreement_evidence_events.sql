begin;

create function private.emit_management_agreement_evidence_event()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(new.organization_id,'management_agreement.evidence_'||new.action,'management_agreement',new.record_id,
    new.operation_id,jsonb_build_object('recordId',new.record_id,'revision',new.revision,'action',new.action));
  return new;
end;
$$;
revoke all on function private.emit_management_agreement_evidence_event() from public,anon,authenticated,service_role;

create trigger emit_management_agreement_evidence_event after insert on private.management_agreement_evidence
  for each row execute function private.emit_management_agreement_evidence_event();

commit;
