-- LOCAL stack only (supabase start / supabase db reset). Runs after the migrations, as the postgres owner.
-- Creates the same non-owner application login role as roles.example.sql, with a throw-away password that is only valid
-- for the local containers. NEVER reuse this file or password for a hosted project: generate a real secret there.
do $$
begin
  if not exists (select from pg_roles where rolname = 'aaf_app') then
    create role aaf_app login password 'aaf_local_only_password' nosuperuser nobypassrls nocreatedb nocreaterole noinherit;
  end if;
end $$;
-- Order matters on PG16+: NOINHERIT must be set before the membership grants (inheritance is fixed per grant).
alter role aaf_app noinherit;
revoke anon, authenticated, aaf_service from aaf_app;
grant anon, authenticated, aaf_service to aaf_app;
