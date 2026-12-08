-- =============================================================================
-- Least privilege for functions in the private schema.
-- =============================================================================
-- Found in the local manual-testing preflight (2026-12-08): every private function revokes
-- the PostgreSQL default PUBLIC EXECUTE grant in its own migration except the two settings
-- helpers added for F-22, so `anon` (through PUBLIC) could execute them. They were not
-- reachable (anon has no USAGE on the private schema) and are pure (no table access, no
-- SECURITY DEFINER), but the grant was unintended.
--
-- Who needs them: the organizations_settings_valid CHECK constraint calls
-- private.valid_org_settings, which calls private.org_setting_int. A CHECK runs with the
-- privileges of the role writing the row: signed-in owners and admins update settings
-- (authenticated) and the server may write organizations (service_role). Security-definer
-- functions (scheduling, retention) call them as their owner. Their explicit grants stay.
--
-- Recurrence is caught by supabase/tests/database/018_private_function_grants.test.sql, which
-- fails if any private function is executable by PUBLIC or anon. (A schema-level
-- `alter default privileges ... revoke ... from public` has no effect: per-schema defaults
-- only add to the global ones, and changing the global default would also affect new
-- functions in the public schema.)

revoke execute on function private.valid_org_settings(jsonb) from public;
revoke execute on function private.org_setting_int(jsonb, text[], integer, integer) from public;
grant execute on function private.valid_org_settings(jsonb) to authenticated, service_role;
grant execute on function private.org_setting_int(jsonb, text[], integer, integer) to authenticated, service_role;
