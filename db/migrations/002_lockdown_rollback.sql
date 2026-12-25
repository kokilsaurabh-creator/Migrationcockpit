-- Undo 002_lockdown.sql (re-opens the tables to the public key, as before). Only for an emergency rollback.
begin;
grant select, insert, update, delete on table app_users, migration_projects, user_permissions, field_mappings,
      project_fixed_rules, "PlantStorageLocationMapping" to anon, authenticated;
alter table app_users           disable row level security;
alter table migration_projects  disable row level security;
alter table user_permissions    disable row level security;
alter table field_mappings      disable row level security;
alter table project_fixed_rules disable row level security;
create policy "Allow full access to PlantStorageLocationMapping" on "PlantStorageLocationMapping"
  for all using (true) with check (true);
commit;
