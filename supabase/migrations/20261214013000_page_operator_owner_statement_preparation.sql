begin;

create index owner_statement_preparation_interests_idx
  on public.ownership_interests(organization_id,property_id,owner_entity_id);

create function public.get_operator_owner_statement_preparation_page(
  p_organization_id uuid,p_after_property_id uuid,p_after_owner_entity_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_can_read_plan boolean;
  v_can_read_historical boolean;
  v_settlement_only boolean;
  v_can_read_invitation_delivery boolean;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if (p_after_property_id is null)<>(p_after_owner_entity_id is null)
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_OWNER_STATEMENT_PREPARATION_PAGE';
  end if;

  v_can_read_plan := private.has_plan_entitlement(p_organization_id,'portal.owner.standard',true);
  v_can_read_historical := exists (
    select 1 from public.organizations o where o.id=p_organization_id and o.status<>'suspended'
  );
  v_settlement_only := not private.has_plan_entitlement(p_organization_id,'portal.owner.standard',false);
  v_can_read_invitation_delivery := private.has_unscoped_org_permission(p_organization_id,'owner.read')
    or private.has_unscoped_org_permission(p_organization_id,'owner.manage');

  return (
    with visible_properties as materialized (
      select p.id,p.name,b.id as book_id,b.functional_currency_code as currency_code
      from public.properties p
      join public.accounting_books b on b.organization_id=p.organization_id and b.id=p.accounting_book_id
      where p.organization_id=p_organization_id
        and private.has_property_access(p.id,'owner.manage')
        and private.has_property_access(p.id,'finance.manage')
    ), linked as (
      select p.id as property_id,p.name as property_name,p.book_id,p.currency_code,
        oe.id as owner_entity_id,oe.display_name as owner_name,oe.email,
        min(oi.effective_from) as effective_from,
        case when bool_or(oi.effective_to is null) then null else max(oi.effective_to) end as effective_to
      from visible_properties p
      join public.ownership_interests oi on oi.organization_id=p_organization_id and oi.property_id=p.id
      join public.owner_entities oe on oe.organization_id=oi.organization_id and oe.id=oi.owner_entity_id and oe.status='active'
      group by p.id,p.name,p.book_id,p.currency_code,oe.id,oe.display_name,oe.email
    ), eligible as materialized (
      select e.*,
        not v_settlement_only and row_number() over (
          partition by e.owner_entity_id order by e.property_name,e.property_id
        )=1 as invite_here
      from linked e
      where v_can_read_plan or (v_can_read_historical and exists (
        select 1 from reporting.owner_statement_snapshots s
        where s.organization_id=p_organization_id and s.owner_entity_id=e.owner_entity_id
          and s.property_id=e.property_id and s.accounting_book_id=e.book_id
      ))
    ), anchor as (
      select property_name,owner_name,property_id,owner_entity_id from eligible
      where property_id=p_after_property_id and owner_entity_id=p_after_owner_entity_id
    ), candidates as materialized (
      select * from eligible
      where p_after_property_id is null or (property_name,owner_name,property_id,owner_entity_id)>(select * from anchor)
      order by property_name,owner_name,property_id,owner_entity_id limit p_limit+1
    ), page as materialized (
      select c.*,private.owner_payable_balance(p_organization_id,c.book_id,c.owner_entity_id,c.property_id) as owner_payable
      from (select * from candidates order by property_name,owner_name,property_id,owner_entity_id limit p_limit) c
    )
    select jsonb_build_object(
      'total',(select count(*) from eligible),
      'invalidCursor',p_after_property_id is not null and not exists(select 1 from anchor),
      'next',case when (select count(*) from candidates)>p_limit then (
        select jsonb_build_object('propertyId',property_id,'ownerEntityId',owner_entity_id) from page
        order by property_name desc,owner_name desc,property_id desc,owner_entity_id desc limit 1
      ) end,
      'items',coalesce((
        select jsonb_agg(jsonb_build_object(
          'organizationId',p_organization_id,'propertyId',p.property_id,'propertyName',p.property_name,
          'ownerEntityId',p.owner_entity_id,'ownerName',p.owner_name,'accountingBookId',p.book_id,
          'currencyCode',p.currency_code,'effectiveFrom',p.effective_from,'effectiveTo',p.effective_to,
          'ownerPayableMinor',p.owner_payable,'settlementOnly',v_settlement_only,'inviteHere',p.invite_here,
          'email',case when p.invite_here then p.email end,'invitationState',relationship.state,
          'invitationDelivery',case when relationship.state='invited' then coalesce(delivery.state,'unknown') end,
          'latestStatement',case when s.id is not null then jsonb_build_object(
            'statementSnapshotId',s.id,'statementSeriesId',s.statement_series_id,'periodStart',s.period_start,'periodEnd',s.period_end,
            'versionNumber',s.version_number,'netOwnerPositionMinor',s.net_owner_position_minor,'remittedMinor',paid.amount_minor,
            'availableToRemitMinor',least(greatest(s.net_owner_position_minor-paid.amount_minor,0),greatest(p.owner_payable,0)),
            'finalizedAt',s.finalized_at
          ) end
        ) order by p.property_name,p.owner_name,p.property_id,p.owner_entity_id)
        from page p
        left join lateral (
          select ls.id,ls.statement_series_id,ls.period_start,ls.period_end,ls.version_number,ls.net_owner_position_minor,ls.finalized_at
          from reporting.owner_statement_snapshots ls
          where ls.organization_id=p_organization_id and ls.owner_entity_id=p.owner_entity_id
            and ls.property_id=p.property_id and ls.accounting_book_id=p.book_id
          order by ls.period_end desc,ls.version_number desc limit 1
        ) s on true
        left join lateral (
          select coalesce(sum(r.amount_minor),0)::bigint as amount_minor
          from public.owner_remittance_records r
          join reporting.owner_statement_snapshots linked on linked.organization_id=r.organization_id and linked.id=r.statement_snapshot_id
          where r.organization_id=p_organization_id and r.owner_entity_id=p.owner_entity_id and r.property_id=p.property_id
            and r.accounting_book_id=p.book_id and linked.statement_series_id=s.statement_series_id
            and linked.owner_entity_id=p.owner_entity_id and linked.property_id=p.property_id and linked.accounting_book_id=p.book_id
        ) paid on s.id is not null
        cross join lateral (
          select case when bool_or(ur.status='active') then 'active'
            when bool_or(ur.status='invited') then 'invited' else 'not_invited' end as state
          from public.user_relationships ur
          where p.invite_here and ur.organization_id=p_organization_id and ur.relationship_type='owner_entity'
            and ur.relationship_id=p.owner_entity_id and ur.status in ('active','invited')
        ) relationship
        left join lateral (
          select private.notification_delivery_state('relationship-invitation:'||i.id::text) as state
          from public.invitations i
          where v_can_read_invitation_delivery and relationship.state='invited'
            and i.organization_id=p_organization_id and i.invitation_type='owner_relationship'
            and i.status='pending' and i.relationship_id=p.owner_entity_id
        ) delivery on true
      ),'[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.get_operator_owner_statement_preparation_page(uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_owner_statement_preparation_page(uuid,uuid,uuid,integer) to authenticated;

commit;
