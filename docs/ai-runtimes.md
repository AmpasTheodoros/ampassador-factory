# AI runtimes (R2.2)

Three ways to run a model. Each result says which one produced it. A workspace uses exactly one of the first two; if it fails, the request fails. Nothing is retried on another runtime.

| Runtime | Where | Billing | How it is chosen |
| --- | --- | --- | --- |
| Cloud API (`api`) | Vercel and local | Metered per call through the AI Gateway. Worst case reserved before the call, actual cost settled after, at most $2 per UTC day (`AAF_AI_DAILY_BUDGET_USD`, enforced in the database) | Default for every workspace |
| Local Model (`local`) | Only when the app runs on your own machine | None: an OpenAI-compatible server (Ollama, LM Studio) on that machine. Never reserved, never recorded as an API cost | Owner selects it in Settings, only when configured. Refused on Vercel by the config check and by the router |
| Personal CLI (`claude_cli_personal`) | Only your terminal | Your own Claude plan and its usage limits | You run `pnpm personal-ai <task> <input.json>`; the result enters the app only through Import in Settings, as a proposal in Approvals |

Every model result carries provider, model, runtime, latency, success or failure, and cost where it applies (`billing`: `api_metered`, `local_no_charge`, or `personal_subscription`).

## Cloud API

```bash
AI_GATEWAY_API_KEY=...            # server-side only
AAF_AI_MODEL_DRAFT=provider/model # AI Gateway model string
AAF_AI_PRICE_IN_PER_M=...         # optional: real prices; otherwise a deliberately high estimate is reserved
AAF_AI_PRICE_OUT_PER_M=...
AAF_AI_DAILY_BUDGET_USD=2         # 2 is the maximum
```

A timeout, invalid output or a connection that broke mid-call is charged at the reserved amount, because the provider may have billed it. A clear refusal from the provider (an HTTP error) releases the reservation.

## Local model

```bash
AAF_LLM_BASE_URL=http://127.0.0.1:11434/v1   # Ollama; LM Studio is usually :1234/v1
AAF_LLM_MODEL=<a model you already pulled>
AAF_LLM_LOCATION=local
```

Settings asks the server for `/models` when the page loads and shows "Configured, not answering" if nothing replies. Nothing is installed or started. `AAF_LLM_LOCATION=cloud` with a remote OpenAI-compatible endpoint is treated as an API runtime, because it is.

## Personal Claude CLI

Uses the official, unmodified `claude` CLI exactly as documented: `claude -p --output-format json`, with the prompt on stdin.

```bash
pnpm personal-ai content_idea   input.json   # { "evidence": "...", "channel": "linkedin|instagram|x|tiktok", "format": "text|video_caption" }
pnpm personal-ai followup_draft input.json   # { "personId", "personName", "firstName", "notes" }
```

What keeps it personal and local:

- **Never in the app.** The runner is not exported from the package index, and an architecture test fails if any application file imports it or starts a process. It refuses to start when `VERCEL`, `VERCEL_ENV` or a serverless marker is set.
- **No credentials handled.** The CLI uses the sign-in it already has. Nothing is read, stored, proxied or shared, and it never serves anyone else's request.
- **No accidental API billing.** `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` and the Bedrock/Vertex/Foundry switches are removed from the child environment, and the script names any it removed.
- **No tools.** `--tools ""` and `--strict-mcp-config`: the model cannot run commands or reach servers. Its output is data: checked against a JSON schema (`--json-schema`), then against task rules (quoted evidence must appear verbatim in your input; no links or email addresses).
- **Bounded.** Two allow-listed tasks, one process per command, a 3-minute limit, `--no-session-persistence`.
- **Reviewed import only.** The result file goes to `personal-ai-results/` (gitignored). Paste it into Settings to create a proposal; the file is validated again on import.

Usage limits: each run counts against your Claude plan's usage limits like any other Claude Code session. The CLI's reported dollar figure is informational; no API account is charged unless you set an API key yourself, which this script refuses to pass on.

## Recommended models

- **API:** `anthropic/claude-haiku-5.5` at $0.10 input and $0.50 output per million tokens (AI Gateway model list, read 2026-11-10). Set `AAF_AI_PRICE_IN_PER_M=0.10` and `AAF_AI_PRICE_OUT_PER_M=0.50` so reservations use real prices; a follow-up then reserves about $0.0013 at worst, so $2 covers roughly 1,500 calls a day.
- **Local, on this machine** (AMD Ryzen 5 4500U, 6 cores, 15.4 GB RAM, integrated Radeon graphics, no NVIDIA GPU): CPU inference only, so a 3 to 4 billion parameter model at 4-bit quantisation (about 2.5 to 3 GB). Larger models would leave too little of the RAM free. Speed on this CPU has not been measured.

## Opt-in smoke tests

```bash
# API: needs a key in your shell, never in a file in the repository
AAF_SMOKE_AI=1 AAF_AI_MODEL_DRAFT=anthropic/claude-haiku-5.5 AAF_AI_PRICE_IN_PER_M=0.10 AAF_AI_PRICE_OUT_PER_M=0.50 pnpm --filter @aaf/brain exec vitest run src/network.smoke.test.ts
# Local: after a local model server is running
AAF_SMOKE_LOCAL=1 AAF_LLM_BASE_URL=http://127.0.0.1:11434/v1 AAF_LLM_MODEL=<model> AAF_LLM_LOCATION=local pnpm --filter @aaf/brain exec vitest run src/network.smoke.test.ts
```

Both use synthetic data, one follow-up call, and the real daily-cap ledger with a $0.05 cap on an in-memory database. The local run also checks that a call over its time limit fails as a timeout and that nothing is ever reserved or recorded as an API cost.

## Smoke results (2026-11-10, this machine)

| Runtime | Result |
| --- | --- |
| Cloud API | Not run: `AI_GATEWAY_API_KEY` and `AAF_AI_MODEL_DRAFT` are not set anywhere available to this checkout. Stopped at that boundary. |
| Local | Not run: nothing answers on 127.0.0.1:11434, :1234 or :8080, and no Ollama or LM Studio install was found. Not installed. |
| Personal CLI | Ran once: `content_idea`, Claude Code 2.1.319, model `claude-opus-5-5`, 11.8 s, billed to the personal plan. The shell had `ANTHROPIC_BASE_URL` set; it was withheld from the CLI. The first attempt failed because the CLI rejects the draft 2020-12 `$schema` reference; fixed and covered by a test. |
