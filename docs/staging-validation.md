# Staging validation runbook

Nothing in this file has been executed against a hosted Supabase project. It is the minimum set of account actions and commands to do it, with the evidence each step should produce. See `docs/supabase-config-review.md` for why each setting is what it is.

## Hard rules

- A **new, dedicated** Supabase project in an EU region, used for nothing else. Never another application's database, never production data.
- `db:migrate` refuses to run unless you name the project ref **and** acknowledge staging; it refuses production-looking names, the transaction pooler, and any database that already contains tables it did not create.
- Nothing here creates a cloud project, pushes to git, or deploys. Those are your actions.
- The service-role key and the owner (`postgres`) connection string never go into Vercel, Trigger.dev or any app environment.

## Status of the hosted project `aaf-staging` (ref `qyxfzzaeubobzzkrfbug`, us-east-1) as of 2026-11-08

Done through the logged-in Supabase CLI, every command scoped by `--remote=<ref>` (no other project touched):

- Read-only inventory: PostgreSQL 17.11, no application tables, nothing in `public` / `supabase_migrations`, no `aaf_*` roles, 0 auth users. Only Supabase's own roles exist.
- `supabase-staging/supabase/config.toml` (declares only what we change) pushed with `supabase config push --remote=<ref> --workdir supabase-staging --yes`: `api.enabled` true -> false, `auth.enable_signup` true -> false, `auth.minimum_password_length` 6 -> 12. Re-diff afterwards shows no declared difference. The local-dev `supabase/config.toml` must NOT be pushed (it would turn email confirmations and MFA off).
- `verify-supabase-surface.mjs` against the project: REST paths answer 401/503, `/auth/v1/health` 200. No before-change baseline was captured.
- TLS: Node's built-in trust store rejects the pooler chain (`SELF_SIGNED_CERT_IN_CHAIN`), so the project's CA must be supplied. The docs publish no download URL or fingerprint (dashboard only), so the CA must be the file downloaded from **Dashboard > Database settings > SSL Configuration**. An earlier trust-on-first-use pin of the chain's root ("Supabase Root 2021 CA", SHA-256 `80:70:25:AD:...:CA:FA`) is only a comparison value now: `staging-preflight.mjs` must show that the downloaded file has this same fingerprint, that verification passes against that file alone, and that the chain the server presents ends in it.
- Pooler host (from `supabase link`, not guessed): `aws-0-us-east-1.pooler.supabase.com`. The direct host `db.<ref>.supabase.co` does not resolve from the development machine (IPv6-only), so the session pooler (5432) is the admin path.
- SSL enforcement is currently **disabled** on the project. Enabling it needs `--experimental` and an explicit go-ahead (the CLI refuses in agent mode); not done.

Not done: migrations, `aaf_app`, live database/RLS/pooler suites, live Auth. They need an owner connection or an explicit grant (see the report).

## A. Account actions (only you can do these)

1. Create the project (name it so it cannot be mistaken for production, e.g. `aaf-staging`; region: EU). Note the **project ref**.
2. Integrations > Data API: turn **Enable Data API OFF**, and turn **Automatically expose new tables** off if offered.
3. Database settings: download the **SSL certificate** (root CA). Optionally enable "enforce SSL".
4. Authentication: disable new sign-ups (users are invited). Create three confirmed users with passwords of 12+ characters: A, B, and (optional) a viewer.
5. Connect dialog: copy the **session pooler** string (port 5432, IPv4, user `postgres.<ref>`) for migrations, and the **transaction pooler** host (port 6543) for the app. Copy the host from the dialog; it cannot be derived from the region.

## B. Environment (shell only, nothing committed)

```
export REF=<project ref>
export AAF_SSL_CA_FILE=/path/to/the-downloaded.crt; export DATABASE_SSL_CA="$(cat "$AAF_SSL_CA_FILE")"; export AAF_STAGING_SSL_CA="$DATABASE_SSL_CA"
export ADMIN_URL='postgresql://postgres.<ref>:<owner password, percent-encoded>@<session pooler host>:5432/postgres'
export APP_PW="$(openssl rand -hex 24)"                      # the aaf_app password; keep it in a password manager
```

## C. Preflight, schema, roles, users (in this order; each step refuses to run if the previous one has not passed)

Secrets are set in the shell or files outside the repository and are never printed: `DATABASE_ADMIN_URL` (the **owner** `postgres.<ref>` through the **session pooler**, port 5432, percent-encoded password), `AAF_SSL_CA_FILE` (the downloaded certificate), and, for step 4 only, `SUPABASE_SERVICE_ROLE_KEY`.

```
export AAF_STAGING_REF=<ref>
# 0. CA only, no database secret: is the downloaded file the CA these poolers really use?
AAF_STAGING_POOLER_HOST=<host from the Connect dialog> node packages/database/scripts/staging-preflight.mjs --tls-only
# 1. full preflight (read-only): CA + hostname + TLS verified, owner reaches only this project, PG17, no tables, no _migrations, no aaf_* roles, 0 auth users
node packages/database/scripts/staging-preflight.mjs
# 2. our checksummed runner (its own guards also apply: EXPECT_HOST/ACK, not production, not port 6543, not another app's database)
export DATABASE_SSL_CA="$(cat "$AAF_SSL_CA_FILE")" DATABASE_ADMIN_URL AAF_MIGRATE_EXPECT_HOST="$AAF_STAGING_REF" AAF_MIGRATE_ACK=staging
pnpm db:migrate -- --check      # expect: pending 0001..0006
pnpm db:migrate                 # expect: applied 0001..0006; a second run: nothing to apply
# 3. the non-owner login role (runs supabase/roles.example.sql; password goes to a file, not the screen)
node packages/database/scripts/staging-roles.mjs --password-out <file outside the repo>
# 4. test users through the Supabase Auth Admin API (not SQL); credentials go to a file, not the screen
SUPABASE_SERVICE_ROLE_KEY=... node packages/database/scripts/staging-auth-users.mjs --out <file outside the repo> --viewer
export APP_URL="postgresql://aaf_app.$AAF_STAGING_REF:$(cat <password file>)@<pooler host>:6543/postgres"
```
The service-role key is used only by step 4, in that one command's environment; it never goes into the app, Vercel or Trigger.dev (`check:env` rejects it).

## D. Surface check (Data API off, Auth alive)

```
node apps/command-center/scripts/verify-supabase-surface.mjs https://$REF.supabase.co <publishable/anon key>
```
Expected: three `PASS Data API off` lines and `PASS Auth answers`. A `FAIL` on the REST lines means the toggle in A.2 is not applied. Report it; do not work around it.

## E. Database suites over the real pooler

```
AAF_TEST_BACKEND=staging AAF_STAGING_MIGRATIONS=external AAF_STAGING_ACK=data-will-be-added \
AAF_STAGING_EXPECT_HOST="$REF" AAF_STAGING_SSL_CA="$DATABASE_SSL_CA" \
AAF_STAGING_ADMIN_URL="$ADMIN_URL" AAF_STAGING_APP_URL="$APP_URL" \
pnpm --filter @aaf/database --filter @aaf/jobs --filter @aaf/brain test
```
(`AAF_STAGING_MIGRATIONS=external` because step C already applied them.) Test data uses random UUIDs; the audit log is append-only, so it stays in the staging database by design.
What this proves, only if it passes: RLS and the grant matrix on hosted defaults, `SET LOCAL ROLE` and tenant context through the transaction pooler, no identity bleed across 120 concurrent requests, atomic budget, write-ahead execution records, the jobs queue (workers, leases, cancel, isolation).
Tests that need a database of their own (`hosted-defaults.test.ts`, `migrate-cli.test.ts`) skip here by design.

## F. Auth (live)

Add the viewer to user A's workspace (owner connection):
```
psql "$ADMIN_URL" -c "insert into memberships(workspace_id, user_id, role) select workspace_id, '<viewer user uuid>', 'viewer' from memberships where user_id = '<user A uuid>' and role = 'owner'"
```
Start the app against staging (environment: `DATABASE_URL=$APP_URL`, `DATABASE_SSL_CA`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `AAF_APP_ORIGIN`; check it first with `pnpm --filter @aaf/command-center check:env -- preview`), then:
```
STAGING_BASE_URL=<app url> STAGING_USER_A_EMAIL=… STAGING_USER_A_PASSWORD=… STAGING_USER_B_EMAIL=… STAGING_USER_B_PASSWORD=… \
[STAGING_VIEWER_EMAIL=… STAGING_VIEWER_PASSWORD=…] pnpm --filter @aaf/command-center e2e:staging
```
Covers: identical error for wrong password and unknown account, cookie flags, sign-out revoking copied cookies, concurrent sessions, tampered cookies, cross-workspace isolation, API 401, viewer role, failed-login rate limit. A skipped suite means it did **not** run.

## G. Opt-in smokes (each bounded; run only with the matching credentials)

- AI: `AAF_SMOKE_AI=1` + `AI_GATEWAY_API_KEY` + `AAF_AI_MODEL_CLASSIFY` (or `AAF_LLM_BASE_URL`/`AAF_LLM_MODEL`); budget capped at 0.05 / 0.10 EUR; then compare recorded cost with the provider dashboard.
- NetworkRadar: needs the read-only key (patch in `docs/networkradar-readonly-key/`, applied and deployed by its owner), then `AAF_SMOKE_NETWORKRADAR=1`.
- Trigger.dev and Vercel Preview: see `docs/deployment.md`; neither is operational until a real hosted run / deployment succeeds.

## Local Supabase stack (optional, needs Docker, which is not installed here)

```
pnpm supabase:start       # applies supabase/migrations (CLI tracker) and seed.sql (aaf_app WITHOUT a password)
pnpm supabase:local-role  # sets a random aaf_app password on the LOCAL stack and prints the URLs; refuses non-local hosts
node apps/command-center/scripts/verify-supabase-surface.mjs http://127.0.0.1:54321 <anon key from `pnpm supabase:status`>
AAF_TEST_BACKEND=staging AAF_STAGING_MIGRATIONS=external AAF_STAGING_ACK=data-will-be-added AAF_STAGING_EXPECT_HOST=127.0.0.1 \
AAF_STAGING_ADMIN_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres AAF_STAGING_APP_URL=<direct URL printed above> \
pnpm --filter @aaf/database test
```
The local pooler is PgBouncer, not Supavisor, and numeric migration names (`0001_…`) are untested with the CLI; a local pass does not substitute for section E.
