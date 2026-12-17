begin read only;

with assessment as (
  select id, company_name, contact_name, contact_email, unit_range, status, revision,
    assigned_actor_id, accepted_at, validation_handoff_at
  from private.enterprise_assessments
  where starts_with(company_name, :'company_prefix')
), evidence as (
  select a.id,a.company_name,a.unit_range,a.status,a.revision,a.assigned_actor_id,a.accepted_at,a.validation_handoff_at,
    (select count(*) from private.outbox_events e where e.aggregate_id=a.id
      and e.event_type='enterprise_assessment.received') as received_events,
    (select count(*) from audit.audit_events e where e.resource_id=a.id
      and e.action_code='enterprise_assessment.received') as received_audits,
    (select count(*) from private.outbox_events e where e.aggregate_id=a.id and e.event_type like 'enterprise_assessment.%' and (
      e.organization_id is not null or position(a.contact_email in e.payload::text)>0
        or position(a.contact_name in e.payload::text)>0
    )) as events_with_contact_or_workspace,
    (select coalesce(jsonb_agg(jsonb_build_object('action',replace(e.action_code,'enterprise_assessment.',''),
      'actorId',e.actor_user_id,'version',(e.after_data->>'revision')::int) order by (e.after_data->>'revision')::int),'[]'::jsonb)
      from audit.audit_events e where e.resource_id=a.id and e.action_code like 'enterprise_assessment.%'
        and e.after_data ? 'revision') as actions
  from assessment a
), claims as (
  select jsonb_build_object(
    'assessmentId', c.assessment_id, 'organizationId', c.organization_id, 'claimedBy', c.claimed_by, 'claimedAt', c.claimed_at,
    'auditMatches', (select coalesce(jsonb_agg(
      e.organization_id=c.organization_id and e.actor_user_id=c.claimed_by and e.correlation_id=c.claim_key
        and e.after_data=jsonb_build_object('assessmentId',c.assessment_id,'claimedAt',c.claimed_at)
    ),'[]'::jsonb) from audit.audit_events e
      where e.resource_id=c.assessment_id and e.action_code='assisted_implementation.workspace_claimed'),
    'outboxMatches', (select coalesce(jsonb_agg(
      e.organization_id=c.organization_id and e.correlation_id=c.claim_key
        and e.payload=jsonb_build_object('assessmentId',c.assessment_id,'claimedAt',c.claimed_at)
    ),'[]'::jsonb) from private.outbox_events e
      where e.aggregate_id=c.assessment_id and e.event_type='assisted_implementation.workspace_claimed')
  ) as receipt
  from private.assisted_workspace_claims c join assessment a on a.id=c.assessment_id
)
select jsonb_build_object(
  'cases',coalesce((select jsonb_agg(to_jsonb(e) order by e.company_name) from evidence e),'[]'::jsonb),
  'claims',coalesce((select jsonb_agg(receipt order by receipt->>'assessmentId') from claims),'[]'::jsonb),
  'workspaces',jsonb_build_object(
    'organizations',(select count(*) from public.organizations),
    'memberships',(select count(*) from public.organization_memberships),
    'subscriptions',(select count(*) from public.organization_subscriptions),
    'assistedClaims',(select count(*) from private.assisted_workspace_claims),
    'imports',(select count(*) from public.import_jobs),
    'properties',(select count(*) from public.properties),
    'invitations',(select count(*) from public.invitations),
    'paymentAttempts',(select count(*) from public.payment_attempts),
    'journals',(select count(*) from public.journal_transactions),
    'notificationJobs',(select count(*) from private.notification_jobs)
  ),
  'providers',jsonb_build_object(
    'stripeConnections',(select count(*) from public.provider_connections),
    'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
    'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
    'resendEvents',(select count(*) from private.resend_notification_events),
    'notificationDeliveries',(select count(*) from private.notification_deliveries)
  )
);

commit;
