begin;

-- Keep the existing exact statement and historical operator authorization in place.
do $$
declare
  definition text:=pg_get_functiondef('public.get_owner_statement_detail(uuid)'::regprocedure);
  projection_anchor constant text:='    ''supersedesSnapshotId'',v_statement.supersedes_snapshot_id,';
begin
  if length(definition)-length(replace(definition,projection_anchor,''))<>length(projection_anchor) then
    raise exception 'OWNER_STATEMENT_VERSION_PROJECTION_CHANGED';
  end if;
  execute replace(definition,projection_anchor,projection_anchor||$projection$
    'versionHistory',(
      with series as not materialized (
        select version.id,version.version_number
        from reporting.owner_statement_snapshots version
        where version.organization_id=v_statement.organization_id
          and version.accounting_book_id=v_statement.accounting_book_id
          and version.owner_entity_id=v_statement.owner_entity_id
          and version.property_id=v_statement.property_id
          and version.currency_code=v_statement.currency_code
          and version.period_start=v_statement.period_start
          and version.period_end=v_statement.period_end
          and version.statement_series_id=v_statement.statement_series_id
      )
      select jsonb_build_object(
        'previous',(select jsonb_build_object('statementSnapshotId',prior.id,'versionNumber',prior.version_number)
          from series prior where prior.id=v_statement.supersedes_snapshot_id and prior.version_number<v_statement.version_number),
        'latest',(select jsonb_build_object('statementSnapshotId',newer.id,'versionNumber',newer.version_number)
          from series newer where newer.version_number>v_statement.version_number order by newer.version_number desc limit 1)
      )
    ),$projection$);
end;
$$;

commit;
