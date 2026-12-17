begin;

create or replace function public.sweep_expired_operational_records(p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grants integer := 0;
  v_records integer := 0;
  v_receipts integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 5000 then
    raise exception using errcode='23514',message='INVALID_SWEEP_LIMIT';
  end if;

  with due as (
    select g.id from private.upload_grants g
    where g.status = 'issued' and g.expires_at <= now()
    order by g.expires_at
    limit p_limit
    for update skip locked
  )
  update private.upload_grants g set status = 'expired'
  from due d where g.id = d.id;
  get diagnostics v_grants = row_count;

  with due as (
    select r.id from private.idempotency_records r
    where r.expires_at <= now()
      -- A retry for an unresolved refund must keep resolving to the same provider refund key.
      and not exists (
        select 1 from public.payment_refunds refund
        where r.route='RefundPayment' and r.resource_type='payment_refund'
          and refund.organization_id=r.organization_id and refund.id=r.resource_id
          and refund.created_by=r.actor_user_id and r.actor_scope='user:'||refund.created_by::text
          and refund.status in ('requested','pending')
      )
    order by r.expires_at
    limit p_limit
    for update skip locked
  )
  delete from private.idempotency_records r using due d where r.id = d.id;
  get diagnostics v_records = row_count;

  -- A receipt may arrive before the notification worker records acceptance.
  -- Keep newly unlinked IDs for two days and preserve receipts with a live accepted email.
  with due as (
    select e.event_id from private.resend_notification_events e
    where e.received_at<=now()-interval '2 days'
      and not exists (
        select 1 from private.notification_deliveries d
        join private.notification_jobs j on j.id=d.notification_job_id and j.channel='email'
        where lower(d.provider_message_id)=e.provider_message_id::text
          and d.status='accepted' and d.provider_code in ('relay','resend')
      )
    order by e.received_at,e.event_id
    limit p_limit
    for update skip locked
  )
  delete from private.resend_notification_events e using due d where e.event_id=d.event_id;
  get diagnostics v_receipts = row_count;

  return jsonb_build_object('expiredUploadGrants',v_grants,'purgedIdempotencyRecords',v_records,
    'purgedUnmatchedResendReceipts',v_receipts);
end;
$$;

commit;
