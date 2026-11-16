-- R5: native publishing (the destinations Buffer cannot cover, or where a live-proven native adapter exists), ported
-- from the SimplyClone tracker. A native channel is a row in publishing_channels with provider 'native', assigned to a
-- brand like any other; its OAuth credentials are stored sealed (AES-256-GCM, key outside the database) and only the
-- workspace-pinned job runner can read the sealed value. The per-publication native state keeps every provider id
-- written before the next call, so a repeated run resumes instead of posting twice.

alter table publishing_channels drop constraint if exists publishing_channels_provider_check;
alter table publishing_channels add constraint publishing_channels_provider_check check (provider in ('buffer', 'mock', 'native'));

create table social_credentials (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  brand_id uuid not null,
  channel_id uuid not null references publishing_channels(id) on delete cascade,
  destination text not null check (destination in ('linkedin', 'youtube', 'instagram', 'facebook', 'tiktok', 'x', 'threads')),
  account_id text not null,
  account_name text not null,
  scopes text[] not null default '{}',
  -- AES-256-GCM sealed JSON of the tokens; the key is AAF_CREDENTIALS_KEY on the server, never in the database
  sealed text not null,
  expires_at timestamptz,
  connected_by text not null,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, channel_id),
  foreign key (workspace_id, brand_id) references brands (workspace_id, id)
);
alter table social_credentials enable row level security;
-- members see that an account is connected, to which brand, and when it expires; never the sealed tokens
create policy social_credentials_u_sel on social_credentials for select to authenticated using (app_role(workspace_id) is not null);
create policy social_credentials_u_ins on social_credentials for insert to authenticated with check (app_is_admin(workspace_id));
create policy social_credentials_u_upd on social_credentials for update to authenticated using (app_is_admin(workspace_id)) with check (app_is_admin(workspace_id));
create policy social_credentials_s_sel on social_credentials for select to aaf_service using (workspace_id = aaf_ws());
create policy social_credentials_s_upd on social_credentials for update to aaf_service using (workspace_id = aaf_ws()) with check (workspace_id = aaf_ws());
grant select (id, workspace_id, brand_id, channel_id, destination, account_id, account_name, scopes, expires_at, connected_by, connected_at, updated_at)
  on social_credentials to authenticated;
grant insert, update on social_credentials to authenticated;
grant select, update on social_credentials to aaf_service;

-- a credential belongs to its channel's brand (checked, so tokens of one brand never serve the other)
create or replace function social_credentials_brand() returns trigger
language plpgsql security definer set search_path = public as $$
declare cb uuid;
begin
  select brand_id into cb from publishing_channels where id = new.channel_id and workspace_id = new.workspace_id and provider = 'native';
  if cb is null or cb <> new.brand_id then raise exception 'cross_brand: credentials must belong to their native channel''s brand'; end if;
  return new;
end $$;
create trigger social_credentials_brand before insert or update of brand_id, channel_id on social_credentials
  for each row execute function social_credentials_brand();

-- native publishing state, one row per publication (the SimplyClone state file, in the database)
create table publication_native_state (
  publication_id uuid primary key references publications(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  destination text not null,
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'published', 'failed', 'uncertain')),
  step text,
  ids jsonb not null default '{}'::jsonb,
  post_id text,
  permalink text,
  error text,
  attempts int not null default 0,
  updated_at timestamptz not null default now()
);
alter table publication_native_state enable row level security;
create policy publication_native_state_u_sel on publication_native_state for select to authenticated using (app_role(workspace_id) is not null);
create policy publication_native_state_s_sel on publication_native_state for select to aaf_service using (workspace_id = aaf_ws());
create policy publication_native_state_s_ins on publication_native_state for insert to aaf_service with check (workspace_id = aaf_ws());
create policy publication_native_state_s_upd on publication_native_state for update to aaf_service using (workspace_id = aaf_ws()) with check (workspace_id = aaf_ws());
grant select on publication_native_state to authenticated;
grant select, insert, update on publication_native_state to aaf_service;
