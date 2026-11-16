-- R5: brands. One workspace (the company OS) publishes for several brands: Ampassador (primary, the company) and
-- Theodoros Ampas (personal). Every piece of content, every social account and every publication belongs to exactly one
-- brand of the same workspace, and the database refuses a publication whose brand differs from its channel's brand,
-- so a post made for one brand can never go out through the other brand's account, whatever the application does.

create table brands (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9-]{2,40}$'),
  name text not null check (length(name) between 1 and 80),
  kind text not null check (kind in ('company', 'personal')),
  is_primary boolean not null default false,
  -- identity, tone, audience, countries, languages, pillars, colours, fonts, logo, website, timezone, publishing
  -- preferences, approval context: shape checked by the application (BrandProfile); nothing here is a secret
  profile jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, slug),
  unique (workspace_id, id)
);
create unique index brands_one_primary on brands (workspace_id) where is_primary;

alter table brands enable row level security;
create policy brands_u_sel on brands for select to authenticated using (app_role(workspace_id) is not null);
create policy brands_u_ins on brands for insert to authenticated with check (app_is_admin(workspace_id));
create policy brands_u_upd on brands for update to authenticated using (app_is_admin(workspace_id)) with check (app_is_admin(workspace_id));
create policy brands_s_sel on brands for select to aaf_service using (workspace_id = aaf_ws());
grant select, insert, update on brands to authenticated;
grant select on brands to aaf_service;

-- the two brands of a workspace: seeded for every existing workspace now and for every new one by trigger
create or replace function app_seed_brands(p_ws uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into brands (id, workspace_id, slug, name, kind, is_primary, profile) values
  (gen_random_uuid(), p_ws, 'ampassador', 'Ampassador', 'company', true,
    jsonb_build_object(
      'website', 'https://ampassador.com',
      'description', 'AI systems, embedded AI consulting and workflow transformation for businesses.',
      'pillars', jsonb_build_array('AI systems', 'Embedded AI consulting', 'Workflow transformation', 'Product demos', 'Case studies', 'Customer problems'),
      'tone', 'Plain, specific and evidence-first. Claims only what our own work shows.',
      'colors', jsonb_build_object('ink', '#101820', 'paper', '#f7f7f2', 'accent', '#dff76a', 'blue', '#355beb'),
      'fonts', jsonb_build_object('heading', 'Geist', 'body', 'Geist', 'mono', 'Geist Mono'),
      'timezone', 'Europe/Athens')),
  (gen_random_uuid(), p_ws, 'theodoros-ampas', 'Theodoros Ampas', 'personal', false,
    jsonb_build_object(
      'description', 'Personal brand: experience, experiments, insights and the founder''s perspective.',
      'pillars', jsonb_build_array('Personal experience', 'Experiments', 'Insights', 'Founder perspective'),
      'tone', 'First person, candid, specific about what was tried and what happened.',
      'timezone', 'Europe/Athens'))
  on conflict do nothing;
end $$;
select app_seed_brands(id) from workspaces;
create or replace function workspaces_seed_brands() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform app_seed_brands(new.id);
  return new;
end $$;
create trigger workspaces_seed_brands after insert on workspaces for each row execute function workspaces_seed_brands();

-- ownership columns; a composite key keeps the brand in the row's own workspace
alter table research_configs add column brand_id uuid;
alter table factory_scripts add column brand_id uuid;
alter table factory_projects add column brand_id uuid;
alter table publishing_channels add column brand_id uuid;
alter table publications add column brand_id uuid;
alter table approvals add column brand_id uuid;
alter table research_configs add constraint research_configs_brand_fk foreign key (workspace_id, brand_id) references brands (workspace_id, id);
alter table factory_scripts add constraint factory_scripts_brand_fk foreign key (workspace_id, brand_id) references brands (workspace_id, id);
alter table factory_projects add constraint factory_projects_brand_fk foreign key (workspace_id, brand_id) references brands (workspace_id, id);
alter table publishing_channels add constraint publishing_channels_brand_fk foreign key (workspace_id, brand_id) references brands (workspace_id, id);
alter table publications add constraint publications_brand_fk foreign key (workspace_id, brand_id) references brands (workspace_id, id);
alter table approvals add constraint approvals_brand_fk foreign key (workspace_id, brand_id) references brands (workspace_id, id);
create index on factory_scripts (workspace_id, brand_id);
create index on factory_projects (workspace_id, brand_id);
create index on publications (workspace_id, brand_id, due_at);

-- existing content was made for the company brand (the only brand until now); social accounts are NOT assigned here:
-- the owner assigns each account to a brand explicitly before it can be used
update research_configs c set brand_id = b.id from brands b where b.workspace_id = c.workspace_id and b.is_primary and c.brand_id is null;
update factory_scripts s set brand_id = b.id from brands b where b.workspace_id = s.workspace_id and b.is_primary and s.brand_id is null;
update factory_projects p set brand_id = s.brand_id from factory_scripts s where s.id = p.script_id and p.brand_id is null;
update publications p set brand_id = b.id from brands b where b.workspace_id = p.workspace_id and b.is_primary and p.brand_id is null;

-- the primary brand of a workspace (security definer: read inside triggers whatever the caller's role)
create or replace function app_primary_brand(p_ws uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select id from brands where workspace_id = p_ws and is_primary
$$;

-- a script takes its brand from the version it revises, else the research opportunity it came from, else the
-- explicitly chosen brand, else (legacy callers only) the primary brand
create or replace function factory_scripts_brand() returns trigger
language plpgsql security definer set search_path = public as $$
declare b uuid;
begin
  if new.parent_id is not null then
    select brand_id into b from factory_scripts where id = new.parent_id and workspace_id = new.workspace_id;
  end if;
  if b is null and new.research_opportunity_id is not null then
    select c.brand_id into b from research_opportunities o join research_configs c on c.id = o.config_id
     where o.id = new.research_opportunity_id and o.workspace_id = new.workspace_id;
  end if;
  new.brand_id := coalesce(b, new.brand_id, app_primary_brand(new.workspace_id));
  return new;
end $$;
create trigger factory_scripts_brand before insert on factory_scripts for each row execute function factory_scripts_brand();

-- a video project always has its script's brand (never chosen separately, so it cannot disagree)
create or replace function factory_projects_brand() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select brand_id into new.brand_id from factory_scripts where id = new.script_id and workspace_id = new.workspace_id;
  if new.brand_id is null then raise exception 'brand_missing: the script has no brand'; end if;
  return new;
end $$;
create trigger factory_projects_brand before insert or update of script_id, brand_id on factory_projects
  for each row execute function factory_projects_brand();

create or replace function research_configs_brand() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.brand_id := coalesce(new.brand_id, app_primary_brand(new.workspace_id));
  return new;
end $$;
create trigger research_configs_brand before insert on research_configs for each row execute function research_configs_brand();

-- approval context: a final-video approval belongs to its project's brand, a publishing approval to its publication's
create or replace function approvals_brand() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.tool_id = 'video.approve_final' and new.payload ? 'projectId' then
    select brand_id into new.brand_id from factory_projects where id = (new.payload->>'projectId')::uuid and workspace_id = new.workspace_id;
  elsif new.tool_id = 'publish.schedule_post' and new.payload ? 'publicationId' then
    select brand_id into new.brand_id from publications where id = (new.payload->>'publicationId')::uuid and workspace_id = new.workspace_id;
  elsif new.tool_id = 'content.prepare_post' then
    -- a post is written for the brand chosen when it was made; a brand id from another workspace is ignored
    select id into new.brand_id from brands
     where workspace_id = new.workspace_id and id::text = coalesce(new.source_context->>'brandId', '');
    new.brand_id := coalesce(new.brand_id, app_primary_brand(new.workspace_id));
  end if;
  return new;
end $$;
create trigger approvals_brand before insert on approvals for each row execute function approvals_brand();
update approvals a set brand_id = p.brand_id from factory_projects p
 where a.tool_id = 'video.approve_final' and a.brand_id is null and p.id = (a.payload->>'projectId')::uuid and p.workspace_id = a.workspace_id;
update approvals a set brand_id = p.brand_id from publications p
 where a.tool_id = 'publish.schedule_post' and a.brand_id is null and p.id = (a.payload->>'publicationId')::uuid and p.workspace_id = a.workspace_id;
update approvals a set brand_id = b.id from brands b
 where a.tool_id = 'content.prepare_post' and a.brand_id is null and b.workspace_id = a.workspace_id and b.is_primary;

-- THE cross-brand guard: a publication needs a brand, and its channel must be assigned to that same brand
create or replace function publications_brand_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare cb uuid;
begin
  if new.brand_id is null then raise exception 'brand_missing: a publication must belong to a brand'; end if;
  select brand_id into cb from publishing_channels where id = new.channel_id and workspace_id = new.workspace_id;
  if cb is null then raise exception 'brand_unassigned: assign this social account to a brand before publishing to it'; end if;
  if cb <> new.brand_id then raise exception 'cross_brand: this account belongs to another brand'; end if;
  return new;
end $$;
create trigger publications_brand_guard before insert or update of brand_id, channel_id on publications
  for each row execute function publications_brand_guard();

alter table research_configs alter column brand_id set not null;
alter table factory_scripts alter column brand_id set not null;
alter table factory_projects alter column brand_id set not null;
