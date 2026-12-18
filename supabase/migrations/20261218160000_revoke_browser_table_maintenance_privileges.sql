begin;

-- Supabase's default privileges give the browser roles (anon, authenticated) TRUNCATE, REFERENCES,
-- TRIGGER and, on Postgres 17, MAINTAIN on every table created in `public`. Migrations here revoke
-- INSERT/UPDATE/DELETE table by table, but never these, so 35 tables still carried them.
--
-- None of them is reachable through the Data API (PostgREST has no request that issues TRUNCATE,
-- LOCK or CREATE TRIGGER), so this is hardening, not a live hole. It matters because TRUNCATE ignores
-- row-level security and the append-only row triggers on the ledger, and MAINTAIN allows LOCK TABLE.
-- Browser roles reach data only through SELECT policies and checked commands; they need none of these.

revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;

do $$
begin
  if current_setting('server_version_num')::integer >= 170000 then
    execute 'revoke maintain on all tables in schema public from anon, authenticated';
    execute 'alter default privileges for role postgres in schema public revoke maintain on tables from anon, authenticated';
  end if;
end
$$;

commit;
