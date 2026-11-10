# NetworkRadar: server-enforced read-only MCP credential

**Status: patch reviewed and tested against the current NetworkRadar `main` (`d51a4fc`) in a scratch clone. NOT applied to the NetworkRadar repository, NOT deployed, and no live key exists.** Each of those steps needs its own approval.

## Why

The shared `MCP_API_KEY` reaches every tool, including `send_email`. The Company OS must not hold it. This patch adds a second, separate credential that the **server** limits to six read tools.

## What the patch changes (`0001-readonly-mcp-credential.patch`, 8 files, +668/-5)

| File | Change |
| --- | --- |
| `src/lib/mcp/scopes.ts` (new) | `READ_ONLY_TOOL_ALLOWLIST`: exactly `get_today_actions`, `search_people`, `get_person`, `get_relationship_brief`, `list_actions`, `get_network_summary`. No wildcard. Allowed JSON-RPC methods: `initialize`, the initialised and cancelled notifications, `ping`, `tools/list`, `tools/call`. Key parsing, hashing, constant-time matching, revocation and expiry |
| `src/lib/mcp/read-only.ts` (new) | A read-scope server registers only allowlisted tools, and refuses to build if one of them is not annotated `readOnlyHint` |
| `src/lib/mcp/audit.ts` (new) | One JSON line per refusal: reason, key **id**, tool or method name, IP. Never the key, never arguments |
| `src/lib/mcp/auth.ts` | A token starting `nrro_` is checked against `MCP_READONLY_KEYS` and gets `scope: "read"` for `MCP_OWNER_ID`. Every existing path (OAuth, `MCP_API_KEY`, dev) stays `scope: "full"` |
| `src/lib/mcp/http.ts` | For read scope, the request body is checked **before** any server or handler exists: a method or tool outside the allowlists, or any batch containing one, gets 403. GET streams and DELETE are refused |
| `src/lib/mcp/server.ts` | Takes the scope and builds the restricted server for read keys |
| `tests/mcp-readonly.test.ts` (new) | 21 tests of the mechanism |
| `tests/mcp-readonly-negative.test.ts` (new) | 21 negative tests against the real request handler (below) |

Nothing else changes. Without `MCP_READONLY_KEYS` set, the server behaves exactly as today.

## Evidence (2026-11-10, scratch clone of `d51a4fc` with the patch applied)

**The six tools are read-only in the current code.** Traced statically through every function they call, including the reworked `todayList` / `chiefDay` eligibility path behind `get_today_actions`: only `findMany`, `findFirst`, `count` and `groupBy`. Every write in those service files belongs to other tools.

**Permission tests against the real `handleMcpHttpRequest`: 42 of 42 pass.**

- The allowlist is exactly the six names, and a read key's `tools/list` returns exactly those six, each `readOnlyHint`.
- Every other tool on the current `main` (more than 40, including the newer `give.ts` tools) returns **403** to a read key before any handler runs, and each refusal is audited without the key.
- Batches cannot smuggle a write, in either order. Look-alike names (case, trailing space, `;`, NUL, `*`) are refused.
- `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get`, `completion/complete`, `logging/setLevel` and `sampling/createMessage` all get 403. GET streams and DELETE are refused.
- A read key resolves to `MCP_OWNER_ID` with `scope: "read"`; the full key keeps `scope: "full"` and still lists every tool. With no read keys configured, an `nrro_` token is simply unknown (401).
- Unknown key: 401. Revoked id: 401 on the next request. Expired entry: 401. Rotation: old and new both work during the overlap; only the new one after the old entry is removed.

**Mutation proofs** (each change made, tests run, change reverted): widening the allowlist with `create_person` fails 9 tests; checking only the first message of a batch fails 2; disabling the revocation check fails 4.

**NetworkRadar's full suite with the patch: 2,087 of 2,089 pass.** The 2 failures (`mcp-widgets` bundle freshness, `social-render-determinism` font metrics) and the 12 type errors (missing Next.js `PageProps` types in a fresh clone) are identical on unpatched `main`: they come from the clone not having run the build step, not from the patch.

**Owner isolation.** One read key maps to the single `MCP_OWNER_ID`, like `MCP_API_KEY`, and every allowlisted tool queries by that owner id. On the Company OS side, the credential is usable only by the one workspace named in `AAF_NETWORKRADAR_WORKSPACE_ID`, and only by its owner or an admin; another workspace is refused before any request (tested there). A Company OS test also fails if the adapter's tool list ever differs from this patch's allowlist.

## To apply (you run these; nothing here deploys)

```bash
cd ../netwrokradar
git fetch origin && git switch -c feat/mcp-readonly-key origin/main
git apply ../ampassador-factory/docs/networkradar-readonly-key/0001-readonly-mcp-credential.patch
npx vitest run tests/mcp-readonly.test.ts tests/mcp-readonly-negative.test.ts
```

Your local `netwrokradar` checkout has uncommitted changes and is behind `origin/main`; branching from `origin/main` keeps them out of this change.

Then, as separate approvals:

1. **Deploy NetworkRadar** with the patch. With no new env variable set, behaviour is unchanged.
2. **Generate a key**: `node docs/networkradar-readonly-key/generate-readonly-key.mjs company-os 2027-05-01T00:00:00Z`. It prints the KEY and the ENTRY once and writes nothing.
3. Put the **ENTRY** (hash only) in NetworkRadar's Vercel env as `MCP_READONLY_KEYS`, in the environment the live NetworkRadar runs in, and redeploy NetworkRadar.
4. Put the **KEY** in the Company OS Preview only, as described in `docs/preview-deployment.md`.

## Rollback

| To undo | Do this | Effect |
| --- | --- | --- |
| One key | Add its id to `MCP_READONLY_REVOKED`, or delete its entry from `MCP_READONLY_KEYS`, then redeploy NetworkRadar | The next request with that key gets 401 |
| The Company OS connection | Delete `NETWORKRADAR_MCP_API_KEY` (or `AAF_NETWORKRADAR_WORKSPACE_ID`) from the Company OS Preview and redeploy it | The Network page shows "not configured"; nothing is read |
| The whole feature | Remove `MCP_READONLY_KEYS`, or revert the patch commit, and redeploy NetworkRadar | Exactly today's behaviour; existing clients were never affected |

## Limits

- Refusals are logged to stdout (Vercel function logs) and last as long as those logs.
- One read key maps to the single `MCP_OWNER_ID`; per-user machine credentials would need more design.
- Key list changes need an env update and a NetworkRadar redeploy to take effect.
- OAuth access is unchanged and remains `full`.
- `readOnlyHint` is a declaration. If someone later adds a write inside one of the six tools, the gate still lets that tool through. The allowlist is a code change that shows up in review, which is where that has to be caught.
