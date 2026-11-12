-- Render worker presence (docs/content-factory.md, "Render worker health").
-- A hosted Studio cannot render; it queues render jobs for a dedicated worker. Without this table the page could only
-- say "queued" forever when no worker is running. Each worker upserts ONE row about itself every poll; the page reads it
-- and says plainly whether rendering is available, what the worker can render, and when it was last seen.
-- Nothing here is a command channel: the page never writes to it and the worker never reads instructions from it.

create table render_workers (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  worker_id text not null check (length(worker_id) between 1 and 80),
  -- 'idle' | 'rendering' | 'stopping'
  state text not null check (state in ('idle', 'rendering', 'stopping')),
  current_render_id uuid,
  -- what this worker can do, measured at start: {ffmpeg, chrome, voices:[langs], renderers:[...], storage, version}
  capabilities jsonb not null default '{}',
  started_at timestamptz not null,
  last_seen_at timestamptz not null,
  primary key (workspace_id, worker_id)
);
create index on render_workers (workspace_id, last_seen_at desc);

alter table render_workers enable row level security;
create policy render_workers_u_sel on render_workers for select to authenticated using (app_role(workspace_id) is not null);
create policy render_workers_s_sel on render_workers for select to aaf_service using (workspace_id = aaf_ws());
create policy render_workers_s_ins on render_workers for insert to aaf_service with check (workspace_id = aaf_ws());
create policy render_workers_s_upd on render_workers for update to aaf_service using (workspace_id = aaf_ws()) with check (workspace_id = aaf_ws());

-- explicit privileges (0006 removed the defaults): members read; only the workspace-pinned worker writes; nobody deletes
grant select on render_workers to authenticated;
grant select, insert, update on render_workers to aaf_service;
