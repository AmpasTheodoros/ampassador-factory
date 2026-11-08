-- LOCAL stack only (supabase start / supabase db reset). Runs after the migrations, as the postgres owner.
-- Creates the non-owner application login role WITHOUT a password. A role with no password cannot log in over the network,
-- so if this file were ever applied to a hosted project (the CLI can: `db push --include-seed`) it would create nothing usable.
-- Locally the password is set by `pnpm supabase:local-role`, which generates a random one and refuses non-local hosts.
do $$
begin
  if not exists (select from pg_roles where rolname = 'aaf_app') then
    create role aaf_app login nosuperuser nobypassrls nocreatedb nocreaterole noinherit;
  end if;
end $$;
-- Order matters on PG16+: NOINHERIT must be set before the membership grants (inheritance is fixed per grant).
alter role aaf_app noinherit;
revoke anon, authenticated, aaf_service from aaf_app;
grant anon, authenticated, aaf_service to aaf_app;
