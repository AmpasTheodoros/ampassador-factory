-- Content Intelligence (docs/content-intelligence.md): what is working in the market + what customers keep asking + our
-- own approved evidence -> ranked content opportunities -> weekly plan -> script (existing Script Studio).
-- Every observation keeps its provenance (source, provider run, observation time). A missing metric is absent, never 0.

-- own work evidence reuses factory_references: kind 'evidence', approved when verified_at is set
alter table factory_references drop constraint if exists factory_references_kind_check;
alter table factory_references add constraint factory_references_kind_check
  check (kind in ('profile', 'reference', 'hook', 'topic', 'evidence'));

create table research_configs (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  market text not null,
  audience text not null,
  countries text[] not null default '{}',
  languages text[] not null default '{}',
  platforms text[] not null default '{}',
  competitors text[] not null default '{}',
  keywords text[] not null default '{}',
  topics text[] not null default '{}',
  period_days int not null default 30 check (period_days between 1 and 365),
  -- hard ceiling for ONE provider run, sent to the provider as maxTotalChargeUsd
  budget_usd numeric not null default 1 check (budget_usd >= 0 and budget_usd <= 50),
  max_items int not null default 30 check (max_items between 1 and 200),
  permitted_use_confirmed boolean not null default false,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table research_runs (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  config_id uuid not null references research_configs(id),
  source text not null check (source in ('apify_instagram', 'apify_tiktok', 'manual_items', 'manual_questions', 'inbox')),
  -- live: a provider was called; manual: a person imported data; connected: our own workspace data
  mode text not null check (mode in ('live', 'manual', 'connected')),
  status text not null default 'starting'
    check (status in ('starting', 'running', 'ingesting', 'succeeded', 'failed', 'aborted', 'timed_out')),
  provider text,
  provider_actor text,
  provider_run_id text,
  provider_dataset_id text,
  input jsonb not null default '{}', -- what was asked for (never a credential)
  budget_usd numeric,
  estimated_usd numeric,
  -- what the provider itself reported; null = not reported (unknown), never assumed to be 0
  cost_usd numeric,
  cost_note text not null default '',
  items_received int not null default 0,
  items_stored int not null default 0,
  duplicates int not null default 0,
  skipped int not null default 0,
  questions_stored int not null default 0,
  error text,
  created_by text not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (workspace_id, provider, provider_run_id)
);
create index on research_runs (workspace_id, config_id, created_at);

create table research_items (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  config_id uuid not null references research_configs(id),
  run_id uuid not null references research_runs(id),
  platform text not null,
  external_id text not null,
  source_url text check (source_url is null or source_url ~ '^https?://'),
  author_handle text, -- public creator account; a commenter is never stored
  author_followers bigint,
  caption text not null default '',
  hashtags text[] not null default '{}',
  format text not null default 'unknown',
  duration_sec numeric,
  published_at timestamptz,
  language text,
  -- views/likes/comments/shares/saves; a missing key means unknown
  metrics jsonb not null default '{}',
  signals jsonb not null default '{}',
  provenance jsonb not null,
  observed_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, config_id, platform, external_id)
);
create index on research_items (workspace_id, config_id, published_at);

create table research_questions (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  config_id uuid not null references research_configs(id),
  run_id uuid not null references research_runs(id),
  item_id uuid references research_items(id),
  origin text not null check (origin in ('comment', 'inbox', 'manual')),
  kind text not null check (kind in ('question', 'objection', 'frustration', 'need')),
  text text not null, -- personal identifiers removed before storage
  text_hash text not null,
  source_url text check (source_url is null or source_url ~ '^https?://'),
  source_label text not null,
  language text,
  asked_at timestamptz,
  observed_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, config_id, text_hash)
);
create index on research_questions (workspace_id, config_id);

-- a snapshot of the latest clustering of one config; recomputed (replaced) on demand
create table research_clusters (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  config_id uuid not null references research_configs(id),
  label text not null,
  kind text not null,
  question_ids uuid[] not null,
  representative_ids uuid[] not null,
  size int not null,
  sample_size int not null,
  source_count int not null,
  first_at timestamptz,
  last_at timestamptz,
  languages text[] not null default '{}',
  confidence text not null check (confidence in ('low', 'medium', 'high')),
  limitations text not null,
  method text not null,
  created_at timestamptz not null default now()
);
create index on research_clusters (workspace_id, config_id);

create table research_opportunities (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  config_id uuid not null references research_configs(id),
  batch_id uuid not null,
  week_of date not null,
  status text not null default 'proposed' check (status in ('proposed', 'planned', 'rejected', 'scripted')),
  rank int not null,
  score numeric not null,
  score_parts jsonb not null,
  topic text not null,
  audience text not null,
  problem text not null,
  -- evidence BY VALUE (kind, id, url, quote, observed) so a later re-clustering cannot change what an opportunity cited
  evidence jsonb not null,
  pattern text not null,
  angle text not null,
  hook text not null,
  format text not null,
  style_template text not null,
  confidence text not null check (confidence in ('low', 'medium', 'high')),
  uncertainty text not null,
  commercial_reason text not null,
  origin text not null check (origin in ('ai_strategist', 'assembled')),
  model jsonb,
  edited_by text,
  script_id uuid references factory_scripts(id),
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on research_opportunities (workspace_id, config_id, week_of);

-- a script made from an opportunity keeps the link (its content also carries the research sources as evidence)
alter table factory_scripts add column research_opportunity_id uuid references research_opportunities(id);

do $$
declare t text;
begin
  foreach t in array array['research_configs','research_runs','research_items','research_questions','research_clusters','research_opportunities']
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

-- clusters are a recomputed snapshot; a question may be removed for privacy (data minimisation)
create policy research_clusters_u_del on research_clusters for delete to authenticated using (app_can_write(workspace_id));
create policy research_questions_u_del on research_questions for delete to authenticated using (app_can_write(workspace_id));
grant delete on research_clusters, research_questions to authenticated;
