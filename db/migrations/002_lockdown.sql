-- =====================================================================
-- 002_lockdown.sql: run AT CUTOVER, after the new app is live on the main URL.
--
-- Closes every table to the public (anon) key, which is published in the old
-- frontend code. After this only the server (service key) can read or write.
-- The OLD app stops working once this runs, so run it only after switching.
-- Undo: 002_lockdown_rollback.sql
-- =====================================================================
begin;
alter table app_users                    enable row level security;
alter table migration_projects           enable row level security;
alter table user_permissions             enable row level security;
alter table field_mappings               enable row level security;
alter table project_fixed_rules          enable row level security;
alter table "PlantStorageLocationMapping" enable row level security;

-- The only existing policy gave everyone full access to storage locations.
drop policy if exists "Allow full access to PlantStorageLocationMapping" on "PlantStorageLocationMapping";

revoke all on table app_users, migration_projects, user_permissions, field_mappings,
                    project_fixed_rules, "PlantStorageLocationMapping" from anon, authenticated;
commit;
