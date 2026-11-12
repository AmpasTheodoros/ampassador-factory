# First protected Vercel Preview (R1.7)

**Status: deployed as a protected Preview on 2026-11-09**, from commit `8f7bbca` in the private repository. The live browser suite passed 9 of 9 over HTTPS and `/api/ready` answers 200.

## Repository

Use a **new private** repository under the personal account, for example `AmpasTheodoros/aaf-command-center`. The existing public repository `AmpasTheodoros/ampassador-factory` is not touched. The runbooks name the staging project and its pooler host, so nothing from this branch may reach a public repository. Git history was scanned for secret API keys, private keys, JWTs and non-placeholder connection strings: the only matches are fake test fixtures.

## Target

| Setting | Value |
| --- | --- |
| GitHub | new private repository; Preview from branch `staging-suite-harness-fixes` |
| Production Branch | `main`, with automatic deployment off (`git.deploymentEnabled` in `vercel.json`) |
| Vercel project | new, for example `aaf-command-center`, with no Production domain |
| Root Directory | `apps/command-center`, with "include files outside the root directory" on |
| Framework | Next.js |
| Install and build | from `apps/command-center/vercel.json`: `pnpm install --frozen-lockfile` at the repository root, then `check:env` and `next build` |
| Node.js | 24.x, from `engines` |
| Functions region | `iad1` (the staging database is in us-east-1). Change it when a production database in another region exists |
| Deployment Protection | Vercel Authentication, scope **All Deployments**, so Preview and generated URLs both require a Vercel login |
| Vercel Toolbar | off for this project: the CSP blocks its script by design |
| Automation bypass | off unless the browser test needs it; store the value only in the test runner's environment |

The build runs `check:env` first, so a forbidden variable or a missing required one fails the deployment before anything is served.

## Why Production cannot serve staging

Four independent layers:

1. `main` does not deploy automatically.
2. No variable is set for the Production environment, so `check:env` fails the build.
3. If staging values were scoped to Production by mistake, `check:env` still fails the build: it names the staging project as forbidden there.
4. If the build guard were bypassed, the running app reports a configuration problem on `VERCEL_ENV=production` and refuses every database connection, which closes sign-in and all pages.

## Environment variables

Set every variable for the **Preview** scope only, on the deployed branch. Do not copy the developer `.env`.

| Variable | Environment | Exposure | Purpose | Validation |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` | Preview | server-only, Sensitive | `aaf_app.<ref>` through the transaction pooler | user `aaf_app`, port 6543, not local; the app also refuses to serve if the role can bypass RLS |
| `DATABASE_SSL_CA` | Preview | server-only | PEM **text** of the project CA (public certificate; no filesystem path exists on Vercel) | contains `BEGIN CERTIFICATE`, no `PRIVATE KEY`; literal `\n` is accepted |
| `NEXT_PUBLIC_SUPABASE_URL` | Preview | public | Supabase Auth | URL, not local |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Preview | public | Supabase Auth client key | starts `sb_publishable_` |
| `AAF_APP_ORIGIN` | Preview | server-only | exact origin for CSRF checks, Server Actions and Secure cookies | `https://`; the stable branch URL |
| `AAF_AUTH_PROVIDER` | Preview | server-only | forces real Supabase Auth | exactly `supabase`; `local` is refused |
| `AAF_JOB_DRIVER` | Preview | server-only | jobs run inside the awaited request | `local` (the default); no Trigger.dev for this Preview |
| `AAF_OWNER_NAME` | Preview | server-only | signature on synthetic drafts | optional |

Must **not** exist in Vercel, and the build fails if they do: `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SERVICE_ROLE_KEY`, `DATABASE_ADMIN_URL`, `AAF_DEV_PASSWORD`, `AAF_DEV_PASSWORD_2`, `AAF_RUNTIME_MODE=e2e`, and any `NEXT_PUBLIC_*` holding a secret key or database URL.

Model access (direct Anthropic API, no gateway; see `docs/ai-runtimes.md`):

| Variable | Environment | Exposure | Purpose | Validation |
| --- | --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | Preview, this branch | server-only, Sensitive | first-party Anthropic API key | never in a `NEXT_PUBLIC_` variable; the build refuses that |
| `AAF_AI_MODEL_DRAFT` | Preview, this branch | server-only | native model id, `claude-haiku-5-5` | must be a native id with an official price |
| `AAF_AI_DAILY_BUDGET_USD` | Preview | server-only | daily ceiling | optional; 2 is the default and the maximum |

NetworkRadar (only after the read-only patch is deployed and a key is generated; see `docs/networkradar-readonly-key/README.md`):

| Variable | Environment | Exposure | Purpose | Validation |
| --- | --- | --- | --- | --- |
| `NETWORKRADAR_MCP_URL` | Preview, this branch | server-only | `https://netwrokradar.vercel.app/mcp` | https only |
| `NETWORKRADAR_MCP_API_KEY` | Preview, this branch | server-only, Sensitive | the read-only key | must start `nrro_`; the full `MCP_API_KEY` is refused by the adapter, which also refuses any server that offers it a non-read tool |
| `AAF_NETWORKRADAR_WORKSPACE_ID` | Preview, this branch | server-only | the one workspace allowed to use the key | a UUID; shown on the Network page to the owner |
| `BUFFER_API_KEY` | Preview, this branch | server-only, Sensitive | a Buffer API key (publish.buffer.com/settings/api) | acts on the whole Buffer account; used only by the workspace below |
| `AAF_PUBLISHING_WORKSPACE_ID` | Preview, this branch | server-only | the one workspace allowed to publish through that key | a UUID; without it publishing stays off |
| `AAF_RELATIONSHIP_AI` | Preview, this branch | server-only | `on` lets real relationship records be sent to the model | defaults to `off`; set only after the live test is approved |

Must not be set: `AI_GATEWAY_API_KEY` and `ANTHROPIC_BASE_URL` (the build fails). Leave unset for this Preview: `AAF_LLM_*`, `TRIGGER_SECRET_KEY`, `AAF_CRON_SECRET`, `SENTRY_DSN`, `LANGFUSE_*`, `NEXT_PUBLIC_POSTHOG_*`.

## Why the branch URL

`AAF_APP_ORIGIN` is one exact value and is read at build time, while each deployment also gets its own unique URL. Use the stable branch URL (`https://<project>-git-<branch>-<team>.vercel.app`) for everything. A form submitted from a unique deployment URL is refused by the CSRF check, by design. Its exact value is known only after the project exists: set it, then redeploy.

## Side effects

`R1_ALLOWED_TOOLS` in `packages/tools/src/builtin.ts` is enforced by the tool gateway at request time and again at execution: internal tasks, the `.eml` export (nothing transmitted), and the read-only NetworkRadar lookup, which needs a connection this Preview does not have. Sending email, Gmail drafts and any tool not listed are refused even if a connector is marked connected. There is no social publishing, CRM write or payment tool. `/api/jobs/tick` answers 401 without a secret and 501 on a hosted database, so no scheduler runs.

## Supabase Auth URLs

Sign-in is password-based on the server, so no redirect path is used by a sign-in flow today. After the Preview exists, set Site URL to the branch URL. Add exact redirect paths only if invitation or recovery emails are introduced later. Add it to `supabase-staging/supabase/config.toml` and push with the scoped command in `docs/staging-validation.md`. No wildcard is needed.

## Session cookies

There is no browser Supabase client and no client component: sign-in and sign-out are Server Actions, and refresh happens in the proxy. Nothing in the browser needs to read the session, so cookies are `HttpOnly`, `Secure` on https, and `SameSite=Lax`. Supabase's guide says HttpOnly is unnecessary because a browser client needs the refresh token; that reason does not apply here. If a browser client is ever added (for example Realtime), HttpOnly must be revisited first, because that client would see no session.

The proxy forwards a refreshed session to Server Components in the same request, so a refresh token is spent only once, and applies the no-cache headers Supabase supplies. `getUser()` is kept over `getClaims()` because only `getUser()` detects a revoked session.

## After authorization, in order

The order matters. Importing a repository in the dashboard deploys immediately, and pushing only the feature branch would make it the Production branch, so neither is used.

1. Create the private repository, add it as a remote named `private`, and push a commit that contains the production guards to its `main` **only**. The public repository's `main` does not contain them.
2. Create the Vercel project through the CLI or API, without importing: settings above, Production Branch `main`.
3. Set Vercel Authentication to **All Deployments** and read it back.
4. Connect the repository to the project, then push the branch. Vercel refuses a branch-scoped variable until both exist.
5. Add the variables for Preview, scoped to the branch. Vercel shortens long branch URLs with a hash, so a predicted `AAF_APP_ORIGIN` can be wrong. Confirm Production lists none.
6. Request the deployment. Pushing a commit already on `main` started no build here, and the API's first deployment of a project became **Production** even with no target set. It failed at `check:env` and served nothing; the second request, with no target, was a Preview.
7. Read the real branch URL. If it differs from the prediction, correct `AAF_APP_ORIGIN` and redeploy.
8. Confirm an anonymous request is refused by Vercel, then check `/api/ready` through an authorized session.
9. Set the Supabase Site URL to the branch URL.
10. Generate the automation bypass secret, kept only in the test runner's environment, and run the protected browser test (R1.7 Phase 8).

On a Hobby team the commit author must be the Vercel account owner, and access requests are limited to one external user.

## Known limits

- Staging SSL enforcement was recorded as disabled on 2026-11-08. The app verifies TLS regardless, but enabling enforcement is still recommended.
- Rate limiting at login keys on the first `x-forwarded-for` entry, which Vercel sets. This has not been observed on Vercel yet.
