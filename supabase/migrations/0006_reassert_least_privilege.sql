-- 0006: end every environment with the SAME, explicit privileges, whatever default privileges the host applies.
--
-- Why: a hosted Supabase project grants new objects in `public` to anon / authenticated / service_role by default
-- (tables: select..truncate; functions: execute; sequences: usage/select/update), and PostgreSQL itself grants EXECUTE on new
-- functions to PUBLIC. 0003 revoked once, but objects created afterwards (rate_limits, jobs, job_events, budget_reservations,
-- the app_* functions of 0004/0005) were never covered. Found by packages/database/src/hosted-defaults.test.ts, which applies
-- hosted-style default privileges before the migrations and compares the final grants with a plain PostgreSQL.
--
-- Effects: (1) future objects created by the migration role are no longer auto-granted; (2) existing grants are stripped and the
-- intended matrix is re-granted; (3) anon keeps only aaf_ws() and the rate-limit functions (it needs those before login);
-- (4) Supabase's service_role holds nothing on application objects (the app never uses it; the Data API must also be off).
-- RLS is untouched. Every later migration must GRANT what it needs explicitly.

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges revoke execute on functions from public;
do $$ begin
  if exists (select from pg_roles where rolname = 'service_role') then
    alter default privileges in schema public revoke all on tables from service_role;
    alter default privileges in schema public revoke all on sequences from service_role;
    alter default privileges in schema public revoke all on functions from service_role;
    revoke all on all tables in schema public from service_role;
    revoke all on all sequences in schema public from service_role;
    revoke execute on all functions in schema public from service_role;
  end if;
end $$;

revoke all on all tables in schema public from anon, authenticated, aaf_service;
revoke all on all sequences in schema public from anon, authenticated, aaf_service;
revoke execute on all functions in schema public from public, anon, authenticated, aaf_service;

-- tables
grant select, insert on action_execution_receipts, action_recommendations, audit_log, cost_events, job_events, source_events, tool_calls to authenticated, aaf_service;
grant select, insert, update on approvals, inbox_items, tasks, workflow_runs to authenticated, aaf_service;
grant select, insert on jobs to authenticated;
grant select, insert, update on jobs to aaf_service;
grant select on budget_reservations to authenticated, aaf_service;
grant select, insert, update on integration_connections to authenticated;
grant select on integration_connections to aaf_service;
grant select on memberships to authenticated;
grant select on workspaces to authenticated, aaf_service;
-- columns users may update (everything else is service-only)
grant update (cancel_requested, updated_at) on jobs to authenticated;
grant update (data_policy, monthly_budget_eur, name) on workspaces to authenticated;
-- sequences (bigserial ids of append-only logs)
grant usage on sequence audit_log_id_seq, job_events_id_seq to authenticated, aaf_service;
-- functions
grant execute on function aaf_ws(), app_rate_hit(text, int, int), app_rate_peek(text, int, int) to anon, authenticated, aaf_service;
grant execute on function app_role(uuid), app_can_write(uuid), app_is_admin(uuid), app_is_owner(uuid) to authenticated, aaf_service;
grant execute on function app_provision_workspace(text) to authenticated; -- users only; the internal service role never provisions a workspace
grant execute on function app_budget_reserve(uuid, uuid, numeric, int), app_budget_settle(uuid, uuid, text, text, int, int, numeric, text),
  app_budget_release(uuid, uuid) to authenticated, aaf_service;
