-- Undo 001_api.sql. Existing data is untouched; only the added objects are removed.
-- Rule history, generation history, SAP tenant settings and the audit log are lost.
begin;
drop function if exists replace_project_rules(text, text, jsonb, text);
drop function if exists apply_mapping_changes(text, jsonb);
drop function if exists set_project_lock(text, text, boolean);
drop function if exists delete_project_cascade(text);
drop function if exists add_generation_run(jsonb);
drop table if exists rule_snapshots;
drop table if exists generation_runs;
drop table if exists audit_log;
drop table if exists sap_tenant_configs;
drop function if exists _touch_updated_at();
drop index if exists project_fixed_rules_project_master_seq_idx;
alter table project_fixed_rules drop column if exists seq;
alter table app_users drop column if exists failed_attempts;
commit;
