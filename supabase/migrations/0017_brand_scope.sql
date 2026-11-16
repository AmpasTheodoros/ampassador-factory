-- R5 correction before release: the owner's brands (Ampassador, Theodoros Ampas) belong to the owner's workspace only.
-- 0015 seeded both into EVERY workspace; that is wrong for client workspaces. 0015 is left as applied (migrations are
-- never edited); this migration replaces its seeding rule and undoes its effect where nothing depends on it.
--
-- After this migration:
-- * every workspace has exactly one primary brand. A new workspace gets a neutral one named after the workspace.
-- * the owner's brands are configured by app_configure_owner_brands(ws), which the application calls only for the
--   workspace named in AAF_BRANDS_WORKSPACE_ID (or, in local and test runtimes, AAF_BRANDS_ALL_WORKSPACES=1).
-- * nothing that already belongs to a brand loses or changes its brand: a brand that anything refers to is kept.

-- 1. new workspaces: one neutral primary brand
create or replace function workspaces_seed_brands() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into brands (id, workspace_id, slug, name, kind, is_primary, profile)
  values (gen_random_uuid(), new.id, 'main', left(new.name, 80), 'company', true, '{}'::jsonb)
  on conflict do nothing;
  return new;
end $$;
drop function if exists app_seed_brands(uuid);

-- 2. existing workspaces. 0015 seeded both brands everywhere AND moved every existing script, project, approval and
--    channel onto the seeded primary "Ampassador", so a client workspace with content refers to it too.
--    * the seeded primary that nobody has edited since (updated_at = created_at) becomes the workspace's neutral brand.
--      It keeps its id, so everything that refers to it keeps its brand; only the name, slug and profile change.
--      The owner's workspace gets Ampassador back from app_configure_owner_brands (step 3), with the same profile.
--    * the seeded "Theodoros Ampas" is removed where nothing refers to it. Where something does, it is kept: content was
--      deliberately made for it, and that is real data.
--    * a brand someone edited is left exactly as it is.
create or replace function app_brand_in_use(p_brand uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from research_configs where brand_id = p_brand)
      or exists (select 1 from factory_scripts where brand_id = p_brand)
      or exists (select 1 from factory_projects where brand_id = p_brand)
      or exists (select 1 from publishing_channels where brand_id = p_brand)
      or exists (select 1 from publications where brand_id = p_brand)
      or exists (select 1 from approvals where brand_id = p_brand)
      or exists (select 1 from social_credentials where brand_id = p_brand)
$$;
delete from brands b where b.slug = 'theodoros-ampas' and not b.is_primary and not app_brand_in_use(b.id);
update brands b set slug = 'main', name = left(w.name, 80), profile = '{}'::jsonb, updated_at = b.created_at
  from workspaces w
 where w.id = b.workspace_id and b.slug = 'ampassador' and b.is_primary and b.updated_at = b.created_at;

-- 3. the owner's brands, configured on request for one workspace. Idempotent; never overwrites a brand that is already
--    configured (an owner's later edits stay). The primary brand becomes Ampassador; Theodoros Ampas is added.
--    Callable only by an owner/admin of that workspace (checked through auth.uid(); a session setting is never trusted).
create or replace function app_configure_owner_brands(p_ws uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not coalesce(app_is_admin(p_ws), false) then
    raise exception 'forbidden: only an owner or admin of the workspace can configure its brands';
  end if;
  update brands set slug = 'ampassador', name = 'Ampassador', kind = 'company', updated_at = now(),
    profile = jsonb_build_object(
      'website', 'https://ampassador.com',
      'description', 'AI systems, embedded AI consulting and workflow transformation for businesses.',
      'pillars', jsonb_build_array('AI systems', 'Embedded AI consulting', 'Workflow transformation', 'Product demos', 'Case studies', 'Customer problems'),
      'tone', 'Plain, specific and evidence-first. Claims only what our own work shows.',
      'colors', jsonb_build_object('ink', '#101820', 'paper', '#f7f7f2', 'accent', '#dff76a', 'blue', '#355beb'),
      'fonts', jsonb_build_object('heading', 'Geist', 'body', 'Geist', 'mono', 'Geist Mono'),
      'timezone', 'Europe/Athens')
   where workspace_id = p_ws and is_primary and slug <> 'ampassador'
     and not exists (select 1 from brands where workspace_id = p_ws and slug = 'ampassador');
  insert into brands (id, workspace_id, slug, name, kind, is_primary, profile)
  values (gen_random_uuid(), p_ws, 'theodoros-ampas', 'Theodoros Ampas', 'personal', false,
    jsonb_build_object(
      'description', 'Personal brand: experience, experiments, insights and the founder''s perspective.',
      'pillars', jsonb_build_array('Personal experience', 'Experiments', 'Insights', 'Founder perspective'),
      'tone', 'First person, candid, specific about what was tried and what happened.',
      'timezone', 'Europe/Athens'))
  on conflict do nothing;
end $$;
revoke all on function app_configure_owner_brands(uuid) from public;
grant execute on function app_configure_owner_brands(uuid) to authenticated;
revoke all on function app_brand_in_use(uuid) from public;

-- 4. a text post has the brand it was written for, or none at all: no silent default to the primary brand
create or replace function approvals_brand() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.tool_id = 'video.approve_final' and new.payload ? 'projectId' then
    select brand_id into new.brand_id from factory_projects where id = (new.payload->>'projectId')::uuid and workspace_id = new.workspace_id;
  elsif new.tool_id = 'publish.schedule_post' and new.payload ? 'publicationId' then
    select brand_id into new.brand_id from publications where id = (new.payload->>'publicationId')::uuid and workspace_id = new.workspace_id;
  elsif new.tool_id = 'content.prepare_post' then
    select id into new.brand_id from brands
     where workspace_id = new.workspace_id and id::text = coalesce(new.source_context->>'brandId', '');
    if new.brand_id is null then
      raise exception 'brand_missing: a post must say which brand it is for';
    end if;
  end if;
  return new;
end $$;
