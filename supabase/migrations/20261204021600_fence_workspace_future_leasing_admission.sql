begin;

-- Starting preparations, reserving an additional signed term, and accepting
-- new appointment times are their own admissions. The existing cancellation
-- and retention paths act on those same rows without these transitions.
create trigger fence_workspace_new_lease_preparation before insert on private.homeowner_lease_setups
  for each row when (new.status='draft') execute function private.fence_workspace_new_work();

create trigger fence_workspace_application_lease_preparation before update of status on public.rental_applications
  for each row when (new.status='lease_preparation' and old.status is distinct from new.status)
  execute function private.fence_workspace_new_work();

create trigger fence_workspace_signed_renewal_schedule before insert on private.tenancy_renewals
  for each row when (new.state='scheduled') execute function private.fence_workspace_new_work();
create trigger fence_workspace_signed_renewal_reschedule before update of state on private.tenancy_renewals
  for each row when (new.state='scheduled' and old.state is distinct from new.state)
  execute function private.fence_workspace_new_work();

create trigger fence_workspace_rental_tour_scheduling
  before update of status,confirmed_start_at,confirmed_end_at,renter_change_pending,renter_preferences_updated_at
  on public.rental_tour_requests for each row when (
    new.cancelled_at is null and (
      (new.status='confirmed' and (old.status is distinct from new.status
        or old.confirmed_start_at is distinct from new.confirmed_start_at
        or old.confirmed_end_at is distinct from new.confirmed_end_at))
      or (new.renter_change_pending and (
        old.renter_change_pending is distinct from new.renter_change_pending
        or old.renter_preferences_updated_at is distinct from new.renter_preferences_updated_at
      ))
    )
  ) execute function private.fence_workspace_new_work();

-- Scheduled renewals can outlive handback and reach the review independently
-- of the current possession counters.
create index tenancy_renewals_workspace_scheduled_idx on private.tenancy_renewals(organization_id)
  where state='scheduled';

do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_anchor text:='      ''pendingAgreements'',';
  v_renewals text:=$sql$      'scheduledRenewals',(select count(*) from private.tenancy_renewals r
        where r.organization_id=p_organization_id and r.state='scheduled'),
$sql$;
begin
  if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
    raise exception 'Workspace renewal count could not match the closure-readiness query';
  end if;
  execute replace(v_definition,v_anchor,v_renewals||v_anchor);
end;
$migration$;

commit;
