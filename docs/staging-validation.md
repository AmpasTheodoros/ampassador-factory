# Staging validation runbook

Sections C1, E and F have been run against the hosted `aaf-staging` project; section F used a local production build, not Vercel. See the status below. See `docs/supabase-config-review.md` for why each setting is what it is.

## Hard rules

- A **new, dedicated** Supabase project in an EU region, used for nothing else. Never another application's database, never production data.
- `db:migrate` refuses to run unless you name the project ref **and** acknowledge staging; it refuses production-looking names, the transaction pooler, and any database that already contains tables it did not create.
- Nothing here creates a cloud project, pushes to git, or deploys. Those are your actions.
- The Supabase secret API key and the owner (`postgres`) connection string never go into Vercel, Trigger.dev or any app environment.

## Status of the hosted project `aaf-staging` (ref `qyxfzzaeubobzzkrfbug`, us-east-1) as of 2026-11-08

Done through the logged-in Supabase CLI, every command scoped by `--remote=<ref>` (no other project touched):

- Read-only inventory: PostgreSQL 17.11, no application tables, nothing in `public` / `supabase_migrations`, no `aaf_*` roles, 0 auth users. Only Supabase's own roles exist.
- `supabase-staging/supabase/config.toml` (declares only what we change) pushed with `supabase config push --remote=<ref> --workdir supabase-staging --yes`: `api.enabled` true -> false, `auth.enable_signup` true -> false, `auth.minimum_password_length` 6 -> 12. Re-diff afterwards shows no declared difference. The local-dev `supabase/config.toml` must NOT be pushed (it would turn email confirmations and MFA off).
- `verify-supabase-surface.mjs` against the project: REST paths answer 401/503, `/auth/v1/health` 200. No before-change baseline was captured.
- TLS: Node's built-in trust store rejects the pooler chain (`SELF_SIGNED_CERT_IN_CHAIN`), so the project's CA must be supplied. The docs publish no download URL or fingerprint (dashboard only), so the CA must be the file downloaded from **Dashboard > Database settings > SSL Configuration**. An earlier trust-on-first-use pin of the chain's root ("Supabase Root 2021 CA", SHA-256 `80:70:25:AD:...:CA:FA`) is only a comparison value now: `staging-preflight.mjs` must show that the downloaded file has this same fingerprint, that verification passes against that file alone, and that the chain the server presents ends in it.
- Pooler host (from `supabase link`, not guessed): `aws-0-us-east-1.pooler.supabase.com`. The direct host `db.<ref>.supabase.co` does not resolve from the development machine (IPv6-only), so the session pooler (5432) is the admin path.
- SSL enforcement is currently **disabled** on the project. Enabling it needs `--experimental` and an explicit go-ahead (the CLI refuses in agent mode); not done.

### Live results as of 2026-11-09

- Initial provisioning (C1) passed on the empty project. Migrations 0001-0006 were applied by the checksummed runner, a second run found nothing to do, and `aaf_app` was created.
- Migration 0007 was applied after `--existing` showed it as the only pending migration and checksums for 0001-0006 matched.
- Section E, with 0007 applied, through the transaction pooler as `aaf_app` with verified TLS: `@aaf/database` 78 passed, 1 skipped; `@aaf/brain` 56 passed, 2 skipped; `@aaf/jobs` 36 passed. Total 170 passed, 3 skipped, 0 failed. The skips are the hosted-defaults simulation, which needs its own database, and the opt-in real-model smoke test.
- The database now holds test records. The audit log is append-only: do not delete it or reset the database to make a check pass.
- Live Auth (F) passed against hosted Supabase Auth from a local production build: main suite 9 passed, 0 failed; genuine session expiry 1 passed after a real wait of about one hour.
- Not done: Vercel Preview, hosted Trigger.dev, the real-model smoke test. SSL enforcement was recorded as disabled on 2026-11-08 and has not been changed.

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

## C. Provisioning and schema checks

Secrets are set in the shell or files outside the repository and are never printed: `DATABASE_ADMIN_URL` (the **owner** `postgres.<ref>` through the **session pooler**, port 5432, percent-encoded password), `AAF_SSL_CA_FILE` (the downloaded certificate), and, for Auth users only, `SUPABASE_SECRET_KEY`.

### C1. Initial provisioning (empty database only, once per project)

Already done for `aaf-staging`. Each step refuses to run if the previous one has not passed. The plain preflight requires an empty database and now correctly refuses this project.

```
export AAF_STAGING_REF=<ref>
# CA only, no database secret: is the downloaded file the CA these poolers really use?
AAF_STAGING_POOLER_HOST=<host from the Connect dialog> node packages/database/scripts/staging-preflight.mjs --tls-only
# read-only: CA + hostname + TLS verified, owner reaches only this project, PG17, no tables, no _migrations, no aaf_* roles, 0 auth users
node packages/database/scripts/staging-preflight.mjs
export DATABASE_SSL_CA="$(cat "$AAF_SSL_CA_FILE")" DATABASE_ADMIN_URL AAF_MIGRATE_EXPECT_HOST="$AAF_STAGING_REF" AAF_MIGRATE_ACK=staging
pnpm db:migrate
# the non-owner login role; the password goes to a file, not the screen
node packages/database/scripts/staging-roles.mjs --password-out <file outside the repo>
export APP_URL="postgresql://aaf_app.$AAF_STAGING_REF:$(cat <password file>)@<pooler host>:6543/postgres"
```

### C2. Existing database: schema and migration validation (safe to repeat, data expected)

Confirm the project first (`pnpm supabase projects list`: name, ref and region must match). Then the read-only check, which never requires an empty database:

```
node packages/database/scripts/staging-preflight.mjs --existing
```

It verifies TLS and the target, that every applied migration matches its local file by checksum, that none is unknown, that `aaf_app` is a plain NOINHERIT login role, and that every application table has RLS. A pending migration fails the check unless it is named:

```
AAF_ALLOWED_PENDING=<new file>.sql node packages/database/scripts/staging-preflight.mjs --existing
pnpm db:migrate -- --check      # must list exactly that file
pnpm db:migrate                 # a second run: nothing to apply
```

Never edit an applied migration: the runner refuses a changed checksum. Add a new one.

## D. Surface check (Data API off, Auth alive)

```
node apps/command-center/scripts/verify-supabase-surface.mjs https://$REF.supabase.co <publishable/anon key>
```
Expected: three `PASS Data API off` lines and `PASS Auth answers`. A `FAIL` on the REST lines means the toggle in A.2 is not applied. Report it; do not work around it.

## E. Repeatable integration tests over the real pooler

```
AAF_TEST_BACKEND=staging AAF_STAGING_MIGRATIONS=external AAF_STAGING_ACK=data-will-be-added \
AAF_STAGING_EXPECT_HOST="$REF" AAF_STAGING_SSL_CA="$DATABASE_SSL_CA" \
AAF_STAGING_ADMIN_URL="$ADMIN_URL" AAF_STAGING_APP_URL="$APP_URL" \
pnpm --filter @aaf/database --filter @aaf/jobs --filter @aaf/brain test
```
(`AAF_STAGING_MIGRATIONS=external` because section C already applied them.) Run C2 first. These suites are repeatable and do not need an empty database: each test harness creates its own random users and workspaces, and files run one at a time. Their records stay in the staging database by design because the audit log is append-only.
What this proves, only if it passes: RLS and the grant matrix on hosted defaults, `SET LOCAL ROLE` and tenant context through the transaction pooler, no identity bleed across 120 concurrent requests, atomic budget, write-ahead execution records, the jobs queue (workers, leases, cancel, isolation).
Tests that need a database of their own (`hosted-defaults.test.ts`, `migrate-cli.test.ts`) skip here by design.

## F. Auth (live)

**Status as of 2026-11-09: passed against hosted Supabase Auth from a local production build over `http://localhost`.** Main suite 9 passed, 0 failed. Genuine expiry 1 passed. Not yet run against a Vercel deployment, so the `Secure` cookie flag has not been exercised over https.

The harness reads the root `.env`, refuses any target other than `AAF_STAGING_REF`, creates fresh users through the Auth Admin API (never by inserting into `auth.users`), keeps their passwords in memory only, starts the app, and deletes Playwright's failure snapshots after each run because they record form fields.

| Name | Where | Used for |
| --- | --- | --- |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | root `.env` | the staging project; the publishable key is passed to the app as `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` |
| `SUPABASE_SECRET_KEY` | root `.env`, harness process only | creating test users; never in the app, Vercel or Trigger.dev |
| `AAF_STAGING_REF`, `AAF_STAGING_POOLER_HOST`, `AAF_SSL_CA_FILE` | root `.env` | target guard, app connection, verified TLS |
| `DATABASE_ADMIN_URL` | root `.env`, harness process only | adding the viewer membership |
| `~/.aaf-staging/aaf_app.password` (or `AAF_APP_PASSWORD_FILE`) | outside the repository | the app's `aaf_app` connection |

The app and Playwright start from explicit allow-lists, so neither inherits the secret key or the owner connection.

```
pnpm --filter @aaf/command-center build
pnpm --filter @aaf/command-center e2e:staging:live            # about a minute
pnpm --filter @aaf/command-center e2e:staging:live --expiry   # waits out the real access-token lifetime, about an hour
```

Run the two commands several minutes apart: the main suite deliberately trips the failed-login rate limit.

The main suite covers: identical error for wrong password and unknown account, cookie flags, sign-out revoking copied cookies, concurrent sessions, tampered cookies, cross-workspace isolation, API 401, viewer role, failed-login rate limit. The expiry suite covers: the Auth server refusing the really expired token, an expired token with no usable refresh token being signed out and refused by the API, and an untouched session renewing through its real refresh token. A skipped suite means it did **not** run. Each run leaves its synthetic users in the staging project.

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
