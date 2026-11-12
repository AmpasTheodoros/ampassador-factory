-- Content Factory (docs/content-factory.md): research references, versioned scripts, saved styles, video projects
-- and their renders. A rendered video becomes publishable only through an approval of that exact render (its sha-256).

create table factory_references (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  kind text not null check (kind in ('profile', 'reference', 'hook', 'topic')),
  url text check (url is null or url ~ '^https?://'),
  platform text,
  creator text,
  title text not null,
  notes text not null default '',
  hook_text text,
  -- what a person observed (pacing, captions, structure, CTA); never copied footage, audio or text
  observations jsonb not null default '{}',
  -- real metrics only, each with its source and date; a missing key means unknown, never zero
  metrics jsonb not null default '{}',
  authorized boolean not null default false,
  created_by text not null,
  created_at timestamptz not null default now(),
  verified_at timestamptz
);
create index on factory_references (workspace_id, kind, created_at);

create table factory_scripts (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  lineage_id uuid not null, -- all versions of one script share it
  version int not null check (version >= 1),
  parent_id uuid references factory_scripts(id),
  title text not null,
  content jsonb not null,
  content_hash text not null,
  origin text not null,
  model jsonb,
  status text not null default 'draft' check (status in ('draft', 'locked')),
  reference_id uuid references factory_references(id),
  created_by text not null,
  created_at timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  unique (workspace_id, lineage_id, version)
);
create index on factory_scripts (workspace_id, created_at);

-- a locked script is immutable: content, hash and lock fields cannot change afterwards
create or replace function factory_script_locked_immutable() returns trigger language plpgsql as $$
begin
  if old.status = 'locked' and (new.content is distinct from old.content or new.content_hash is distinct from old.content_hash
      or new.status is distinct from old.status or new.title is distinct from old.title) then
    raise exception 'a locked script cannot be changed; create a new version';
  end if;
  return new;
end $$;
create trigger factory_scripts_locked before update on factory_scripts for each row execute function factory_script_locked_immutable();

create table factory_styles (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  base_template text not null,
  params jsonb not null,
  blueprint jsonb, -- custom style builder observations; reference URL kept as provenance only
  created_by text not null,
  created_at timestamptz not null default now()
);

create table factory_projects (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  script_id uuid not null references factory_scripts(id),
  template_id text not null,
  style_params jsonb not null,
  style_id uuid references factory_styles(id),
  voice text not null,
  status text not null default 'draft' check (status in ('draft', 'rendering', 'ready', 'failed', 'approved')),
  current_render_id uuid,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table factory_renders (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references factory_projects(id),
  version int not null,
  script_id uuid not null references factory_scripts(id),
  script_hash text not null,
  template_id text not null,
  style_params jsonb not null,
  voice text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  renderer text not null,
  storage_key text, -- relative to the media root; never a URL
  sha256 text,
  bytes bigint,
  duration_ms int,
  width int,
  height int,
  probe jsonb,
  storyboard jsonb,
  critique jsonb,
  reused_beats jsonb,
  -- provider cost of this render (EUR); 0 for local ffmpeg + offline voice, recorded explicitly, never assumed
  cost_eur numeric not null default 0,
  cost_note text not null default '',
  job_id uuid,
  approval_id uuid references approvals(id),
  error text,
  created_by text not null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  unique (workspace_id, project_id, version)
);
create index on factory_renders (workspace_id, project_id, version);

do $$
declare t text;
begin
  foreach t in array array['factory_references','factory_scripts','factory_styles','factory_projects','factory_renders']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (app_role(workspace_id) is not null)', t || '_u_sel', t);
    execute format('create policy %I on %I for insert to authenticated with check (app_can_write(workspace_id))', t || '_u_ins', t);
    execute format('create policy %I on %I for update to authenticated using (app_can_write(workspace_id)) with check (app_can_write(workspace_id))', t || '_u_upd', t);
    execute format('create policy %I on %I for select to aaf_service using (workspace_id = aaf_ws())', t || '_s_sel', t);
    execute format('grant select, insert, update on %I to authenticated', t);
    execute format('grant select on %I to aaf_service', t);
  end loop;
end $$;

-- the render worker (service role, one workspace) records progress and results; nothing else
create policy factory_renders_s_upd on factory_renders for update to aaf_service using (workspace_id = aaf_ws()) with check (workspace_id = aaf_ws());
create policy factory_projects_s_upd on factory_projects for update to aaf_service using (workspace_id = aaf_ws()) with check (workspace_id = aaf_ws());
grant update on factory_renders, factory_projects to aaf_service;
-- (trigger functions fire without an EXECUTE grant; none is given)
