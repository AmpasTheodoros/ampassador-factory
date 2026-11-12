-- Phase 1 of the Content & Revenue Engine: publishing channels and publications (docs/content-revenue-engine.md).
-- Nothing here can publish: a publication only reaches a provider through a double-confirmed `publish.schedule_post`
-- approval executed by the tool gateway. These tables hold what was requested and what the provider reported.

create table publishing_channels (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null check (provider in ('buffer', 'mock')),
  provider_channel_id text not null,
  network text not null check (network ~ '^[a-z_]{2,32}$'), -- provider's service name, e.g. twitter, instagram, tiktok
  account_key text not null, -- the social account behind the channel (provider service id or display name), for the one-provider rule
  name text not null,
  timezone text,
  premium boolean not null default false, -- e.g. X Premium raises the text limit; set by the owner, never guessed
  is_canonical boolean not null default false,
  disconnected boolean not null default false,
  discovered_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider, provider_channel_id)
);
-- one canonical publishing provider per social account: the same account can never be scheduled through two providers
create unique index publishing_channels_one_canonical on publishing_channels (workspace_id, network, account_key) where is_canonical;

create table publications (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  source_approval_id uuid not null references approvals(id),
  content_hash text not null, -- payload hash of the approved content version
  text text not null,
  channel_id uuid not null references publishing_channels(id),
  due_at timestamptz not null,
  timezone text not null default 'Europe/Athens', -- the zone the person chose the time in (display only; due_at is absolute)
  status text not null default 'awaiting_approval' check (status in
    ('awaiting_approval', 'rejected', 'scheduling', 'scheduled', 'sent', 'error', 'unknown_outcome', 'canceled')),
  publish_approval_id uuid references approvals(id),
  provider_post_id text,
  provider_status text,
  provider_error text,
  last_synced_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on publications (workspace_id, due_at);
-- the same approved content cannot be live twice on the same channel
create unique index publications_one_live on publications (workspace_id, source_approval_id, channel_id)
  where status not in ('rejected', 'error', 'canceled');
create unique index publications_provider_post on publications (workspace_id, channel_id, provider_post_id) where provider_post_id is not null;

alter table publishing_channels enable row level security;
alter table publications enable row level security;

-- end users: members read; owner/admin manage channels; members propose publications; owner/admin change them
create policy pub_channels_u_sel on publishing_channels for select to authenticated using (app_role(workspace_id) is not null);
create policy pub_channels_u_ins on publishing_channels for insert to authenticated with check (app_is_admin(workspace_id));
create policy pub_channels_u_upd on publishing_channels for update to authenticated using (app_is_admin(workspace_id)) with check (app_is_admin(workspace_id));
create policy publications_u_sel on publications for select to authenticated using (app_role(workspace_id) is not null);
create policy publications_u_ins on publications for insert to authenticated with check (app_can_write(workspace_id));
create policy publications_u_upd on publications for update to authenticated using (app_is_admin(workspace_id)) with check (app_is_admin(workspace_id));

-- internal runner (approval execution, status sync): confined to one workspace
create policy pub_channels_s_sel on publishing_channels for select to aaf_service using (workspace_id = aaf_ws());
create policy publications_s_sel on publications for select to aaf_service using (workspace_id = aaf_ws());
create policy publications_s_upd on publications for update to aaf_service using (workspace_id = aaf_ws()) with check (workspace_id = aaf_ws());

-- explicit privileges (0006: nothing is granted by default); nobody deletes
grant select, insert, update on publishing_channels to authenticated;
grant select on publishing_channels to aaf_service;
grant select, insert, update on publications to authenticated;
grant select, update on publications to aaf_service;
