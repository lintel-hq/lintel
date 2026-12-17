-- Migration 029: self-registration support on app_user (BE-L7).
-- Preserves the 32-table architecture and all existing rows:
--   1. Adds nullable full_name to app_user so public sign-up captures registrant name.
--   2. Allows disabled tenant accounts to exist without a tenant_id until an
--      administrator links them to an existing tenant record and activates them;
--      active tenant accounts still require tenant_id IS NOT NULL at the DB level.
-- DOWN: ALTER TABLE app_user DROP CONSTRAINT ck_app_user_tenant_scope;
-- DOWN: ALTER TABLE app_user ADD CONSTRAINT ck_app_user_tenant_scope CHECK ((tenant_id IS NOT NULL)=(role='tenant'));
-- DOWN: ALTER TABLE app_user DROP CONSTRAINT ck_app_user_full_name;
-- DOWN: ALTER TABLE app_user DROP COLUMN full_name;

BEGIN;

ALTER TABLE app_user ADD COLUMN full_name text;
ALTER TABLE app_user ADD CONSTRAINT ck_app_user_full_name
  CHECK (full_name IS NULL OR length(btrim(full_name)) > 0);

ALTER TABLE app_user DROP CONSTRAINT ck_app_user_tenant_scope;
ALTER TABLE app_user ADD CONSTRAINT ck_app_user_tenant_scope
  CHECK (
    (role <> 'tenant' AND tenant_id IS NULL)
    OR (role = 'tenant' AND (tenant_id IS NOT NULL OR status = 'disabled'))
  );

COMMIT;
