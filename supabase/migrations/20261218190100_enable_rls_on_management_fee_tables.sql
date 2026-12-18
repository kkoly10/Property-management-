begin;

-- The management fee tables live in private, which browser roles cannot reach, and 20261218190000
-- already revokes every privilege on them. Enabling row-level security as well (with no policies)
-- matches most private tables: if a grant ever slipped through, rows would still be invisible.
-- Definer commands owned by the table owner are unaffected.
alter table private.management_fee_policies enable row level security;
alter table private.management_fee_postings enable row level security;

commit;
