# AI runtimes (R2.2)

Three ways to run a model. Each result says which one produced it. A workspace uses exactly one of the first two; if it fails, the request fails. Nothing is retried on another runtime.

| Runtime | Where | Billing | How it is chosen |
| --- | --- | --- | --- |
| Cloud API (`api`) | Vercel and local | The Anthropic API, called directly at `https://api.anthropic.com` (no gateway). Worst case reserved before the call, actual cost settled after, at most $2 per UTC day (`AAF_AI_DAILY_BUDGET_USD`, enforced in the database) | Default for every workspace |
| Local Model (`local`) | Only when the app runs on your own machine | None: an OpenAI-compatible server (Ollama, LM Studio) on that machine. Never reserved, never recorded as an API cost | Owner selects it in Settings, only when configured. Refused on Vercel by the config check and by the router |
| Personal CLI (`claude_cli_personal`) | Only your terminal | Your own Claude plan and its usage limits | You run `pnpm personal-ai <task> <input.json>`; the result enters the app only through Import in Settings, as a proposal in Approvals |

Every model result carries provider, model, runtime, latency, success or failure, and cost where it applies (`billing`: `api_metered`, `local_no_charge`, or `personal_subscription`).

## Cloud API (Anthropic, direct)

```bash
ANTHROPIC_API_KEY=...               # server-side only; on Vercel, Preview scope only, marked Sensitive; never NEXT_PUBLIC_
AAF_AI_MODEL_DRAFT=claude-haiku-5-5 # native Anthropic id, no "anthropic/" prefix
AAF_AI_DAILY_BUDGET_USD=2           # 2 is the maximum
```

- **Direct only.** `@ai-sdk/anthropic` with the base URL pinned to `https://api.anthropic.com/v1`, so an `ANTHROPIC_BASE_URL` in the environment cannot redirect it (a test proves this). A bare model string is refused, because the AI SDK would resolve it through the Vercel AI Gateway. The build fails if `AI_GATEWAY_API_KEY` or `ANTHROPIC_BASE_URL` is set, or if any `NEXT_PUBLIC_` variable holds an Anthropic key.
- **Official prices only.** `ANTHROPIC_PRICES` in `packages/brain/src/providers.ts` holds Anthropic's first-party prices (USD per million tokens, checked 2026-11-10). A model not listed there gets no provider and fails the build check, because its cost could not be bounded. `claude-haiku-5-5`: $0.10 input / $0.50 output up to 100K input tokens, $0.50 / $2.50 above that for the whole request; cache reads 0.1x input; cache writes 1.25x (5-minute) or 2x (1-hour) input.
- **Reserve before, settle after.** The reserve can never be lower than the bill: input is bounded by UTF-8 bytes (no tokenizer produces more tokens than bytes, which also covers Greek text), plus 2,000 tokens for framing and the output schema, priced as if every input token were a 1-hour cache write, with the long-context card when the bound passes 100K, the full output budget (thinking included), and every SDK retry. The settled cost comes from the usage Anthropic reports, with cache reads and writes at their own rates.
- **Unknown outcomes.** A timeout, invalid output or a connection that broke mid-call is charged at the reserved amount, because Anthropic may have billed it. A clear error answer (an HTTP status) releases the reservation.
- **Provenance.** Each cost row records provider `anthropic` and the model id Anthropic reports it served.
- **Effort.** Calls ask for `effort: "low"`: Claude Haiku 5.5 thinks by default and thinking is billed as output, inside the same output budget.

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

- **API:** `claude-haiku-5-5`. A relationship follow-up reserves roughly $0.004 at worst under the rules above and is settled at its real cost, far lower; the $2 cap therefore allows hundreds of calls a day even counted at the worst case.
- **Local, on this machine** (AMD Ryzen 5 4500U, 6 cores, 15.4 GB RAM, integrated Radeon graphics, no NVIDIA GPU): CPU inference only, so a 3 to 4 billion parameter model at 4-bit quantisation (about 2.5 to 3 GB). Larger models would leave too little of the RAM free. Speed on this CPU has not been measured.

## Opt-in smoke tests

```bash
# API: needs a key in your shell, never in a file in the repository
AAF_SMOKE_AI=1 AAF_AI_MODEL_DRAFT=claude-haiku-5-5 pnpm --filter @aaf/brain exec vitest run src/network.smoke.test.ts   # with ANTHROPIC_API_KEY exported in this shell
# Local: after a local model server is running
AAF_SMOKE_LOCAL=1 AAF_LLM_BASE_URL=http://127.0.0.1:11434/v1 AAF_LLM_MODEL=<model> AAF_LLM_LOCATION=local pnpm --filter @aaf/brain exec vitest run src/network.smoke.test.ts
```

Both use synthetic data, one follow-up call, and the real daily-cap ledger with a $0.05 cap on an in-memory database. The local run also checks that a call over its time limit fails as a timeout and that nothing is ever reserved or recorded as an API cost.

## Smoke results (2026-11-10, this machine)

| Runtime | Result |
| --- | --- |
| Cloud API | Not run: no `ANTHROPIC_API_KEY` is available to this checkout. Stopped at that boundary. Direct routing, pricing and settlement are covered by tests against a stand-in for api.anthropic.com. |
| Local | Not run: nothing answers on 127.0.0.1:11434, :1234 or :8080, and no Ollama or LM Studio install was found. Not installed. |
| Personal CLI | Ran once: `content_idea`, Claude Code 2.1.319, model `claude-opus-5-5`, 11.8 s, billed to the personal plan. The shell had `ANTHROPIC_BASE_URL` set; it was withheld from the CLI. The first attempt failed because the CLI rejects the draft 2020-12 `$schema` reference; fixed and covered by a test. |
