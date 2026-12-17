begin;

-- Add the reviewed metadata within the existing owner and MFA snapshot limits.
-- Original files continue through the same document version RLS and clean-file checks.
do $$
declare
  v_definition text:=pg_get_functiondef('public.prepare_portfolio_export(uuid,boolean)'::regprocedure);
  v_audit_marker text:=$marker$    select 'audit_history' as dataset,q.id::text as row_key,to_jsonb(q) as row_data$marker$;
  v_list_marker text:=$marker$'deposits','documents','audit_history','document_versions'$marker$;
  v_dataset text:=$dataset$    select 'management_agreement_evidence' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id,t.record_id,t.revision,t.action,t.property_id,t.accounting_book_id,t.owner_entity_id,
        t.ownership_interest_id,t.manager_entity_id,t.document_version_id,t.document_sha256,t.signed_on,
        t.starts_on,t.ends_on,t.review_version,t.reviewed_at
      from private.management_agreement_evidence t where t.organization_id=p_organization_id
        and private.can_read_document_version(t.document_version_id) limit 10001) q
    union all
$dataset$;
begin
  if strpos(v_definition,v_audit_marker)=0 or strpos(v_definition,v_list_marker)=0 then
    raise exception 'Management agreement evidence export could not find the expected snapshot body';
  end if;
  execute replace(replace(v_definition,v_audit_marker,v_dataset||v_audit_marker),v_list_marker,
    $replacement$'deposits','documents','management_agreement_evidence','audit_history','document_versions'$replacement$);
end;
$$;

commit;
