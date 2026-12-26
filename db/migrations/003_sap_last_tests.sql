-- 003: remember the last connection test per SAP service (shown on the SAP tenant settings screen).
alter table sap_tenant_configs add column if not exists last_tests jsonb not null default '{}'::jsonb;
