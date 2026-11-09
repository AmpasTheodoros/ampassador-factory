-- R2.2: which model runtime a workspace uses. Exactly one; there is no automatic fallback between them.
-- 'api' is metered and budgeted; 'local' is an OpenAI-compatible server on the operator's own machine.
-- The personal Claude CLI is deliberately not a value here: it never runs inside the application.
alter table workspaces add column ai_runtime text not null default 'api' check (ai_runtime in ('api', 'local'));
-- only the owner may change it (workspaces_u_upd already limits updates to app_is_owner)
grant update (ai_runtime) on workspaces to authenticated;
