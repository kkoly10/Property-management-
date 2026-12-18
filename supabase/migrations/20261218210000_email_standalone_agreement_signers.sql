begin;

-- Renters named on a standalone rental agreement (one sent from Lease signing, not from an approved
-- application) were never told it existed: issue_rental_agreement writes rental_agreement.issued, and no
-- trigger read it. Application-linked agreements already email the applicant a claim link
-- (rental_agreement_signing_requested) and each named co-lessee (rental_agreement_co_lessee_requested).
-- A standalone agreement's renters are existing verified accounts, which is exactly the co-lessee case:
-- "an agreement is ready for your signature, sign in with your verified account". So each standalone renter
-- now gets that email, under the co-lessee path's idempotency key. The worker re-checks the notice when it
-- claims the job (private.rental_co_lessee_notice_allowed): the agreement must still be open and the renter
-- still unsigned, so a lease that is signed, voided or expired before the next run sends nothing.
create function private.queue_standalone_agreement_signing_requests()
returns trigger language plpgsql set search_path = ''
as $$
begin
  insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
  select a.organization_id,'rental_agreement_co_lessee_requested',
    case when p.locale in ('en-US','en-CA','es-MX','fr-CA') then p.locale else 'en-US' end,'email',s.user_id,
    jsonb_build_object('agreementId',a.id),'rental-agreement-co-lessee:'||a.id::text||':'||s.user_id::text
  from private.rental_agreements a
  join private.rental_agreement_signers s on s.agreement_id=a.id and s.capacity='lessee'
  join auth.users u on u.id=s.user_id and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
  left join public.profiles p on p.user_id=s.user_id
  where a.id::text=new.payload->>'agreementId' and a.organization_id=new.organization_id and a.status='open'
    and not exists(select 1 from private.rental_agreement_application_links l where l.agreement_id=a.id)
  on conflict(channel,idempotency_key) do nothing;
  return new;
end;
$$;
revoke all on function private.queue_standalone_agreement_signing_requests() from public,anon,authenticated,service_role;

create trigger queue_standalone_agreement_signing_requests after insert on private.outbox_events
for each row when (new.event_type='rental_agreement.issued')
execute function private.queue_standalone_agreement_signing_requests();

commit;
