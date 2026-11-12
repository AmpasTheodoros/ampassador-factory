-- Durable media for the Content Factory and video publishing (docs/content-factory.md, "Hosted media").
-- Renders are stored privately (storage_backend 'supabase': private bucket; 'local': the worker's disk, dev only).
-- A video that is scheduled gets its OWN provider-facing copy (publication_assets): Buffer must fetch a public, stable URL
-- until the post publishes, so the approved file is copied to a separate public bucket under an unguessable path. Deleting
-- that copy revokes it without touching the private original. Rows here are what makes cleanup safe.

alter table factory_renders
  add column storage_backend text check (storage_backend in ('local', 'supabase')),
  add column content_type text,
  add column upload_verified_at timestamptz,
  add column heartbeat_at timestamptz;

-- a video publication names the exact approved render (its sha-256); text posts leave these null
alter table publications
  add column media_render_id uuid references factory_renders(id),
  add column media_sha256 text check (media_sha256 is null or media_sha256 ~ '^[0-9a-f]{64}$');

create table publication_assets (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  publication_id uuid not null references publications(id),
  render_id uuid not null references factory_renders(id),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bigint not null,
  backend text not null check (backend in ('local', 'supabase')),
  bucket text not null,
  object_key text not null, -- contains a 128-bit random token: the public URL is a capability, never listed
  public_url text not null,
  status text not null default 'active' check (status in ('active', 'revoked', 'deleted')),
  -- never deleted before this; set once the publication outcome is known (sent + grace, or failed/rejected + grace)
  retain_until timestamptz,
  reason text,
  created_by text not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  deleted_at timestamptz,
  unique (backend, bucket, object_key)
);
-- one live provider asset per publication
create unique index publication_assets_one_active on publication_assets (workspace_id, publication_id) where status = 'active';
create index on publication_assets (workspace_id, status, retain_until);

alter table publication_assets enable row level security;
create policy pub_assets_u_sel on publication_assets for select to authenticated using (app_role(workspace_id) is not null);
create policy pub_assets_u_upd on publication_assets for update to authenticated using (app_is_admin(workspace_id)) with check (app_is_admin(workspace_id));
create policy pub_assets_s_sel on publication_assets for select to aaf_service using (workspace_id = aaf_ws());
create policy pub_assets_s_ins on publication_assets for insert to aaf_service with check (workspace_id = aaf_ws());
create policy pub_assets_s_upd on publication_assets for update to aaf_service using (workspace_id = aaf_ws()) with check (workspace_id = aaf_ws());

-- explicit privileges (0006): users read and (admins) revoke; the execution job and the cleanup job write; nobody deletes rows
grant select, update on publication_assets to authenticated;
grant select, insert, update on publication_assets to aaf_service;
