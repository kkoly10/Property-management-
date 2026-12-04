begin;

create index rental_evidence_files_workspace_scan_readiness_idx
  on private.rental_application_evidence_files(organization_id,status,application_id)
  where status in ('quarantined','scanning','rejected');

-- A paused workspace stops admitting restricted scans, but its editable packets
-- still need disposition. A claimed scan can remain in flight across packet
-- closure until its lease expires. Rejected files on terminal packets remain
-- subject to the separate retention and purge rules.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_anchor text:=$anchor$      'providerEventsRequiringReview',($anchor$;
  v_counts text:=$counts$      'queuedOrClaimedRentalEvidenceScans',(select count(*)
        from private.rental_application_evidence_files f
        join private.rental_application_evidence_packets e on e.organization_id=f.organization_id
          and e.application_id=f.application_id
        where f.organization_id=p_organization_id and f.status in ('quarantined','scanning')
          and (e.status in ('draft','changes_requested')
            or (f.status='scanning' and f.claim_id is not null and f.claim_until>v_checked_at))),
      'rentalEvidenceScansRequiringReview',(select count(*)
        from private.rental_application_evidence_files f
        join private.rental_application_evidence_packets e on e.organization_id=f.organization_id
          and e.application_id=f.application_id
        where f.organization_id=p_organization_id and f.status='rejected' and e.status in ('draft','changes_requested')),
$counts$;
begin
  if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
    raise exception 'Restricted evidence scan readiness could not match the canonical projection';
  end if;
  execute replace(v_definition,v_anchor,v_counts||v_anchor);
end;
$migration$;

commit;
