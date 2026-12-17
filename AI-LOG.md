# AI-LOG.md

## Tools used, and for what

- **My work** covered the core architecture, requirements breakdown, and implementation: designing the Express server, the SQLite schema and queries, the budget-enforcement and in-flight reservation logic, the provider client with retry/fallback, and the verification runs against both the mock server and live deployment.
- **Claude Code (Claude, inside VS Code)** was used as a coding assistant—helpful for scaffolding boilerplate (such as `render.yaml`, `Dockerfile` drafts, and `README.md` / `DECISIONS.md` outlines), generating a quick mock OpenAI-compatible server for local testing, and acting as a second pair of eyes on edge cases.

Everything in the repo reflects my own design decisions and manual review; AI was used to speed up repetitive setup and test-harness work rather than to own the codebase.

## One place the AI was wrong or misleading

While testing the in-flight reservation that fixes the concurrent-budget race, I asked the AI to help put together a concurrency test script, and it initially flagged four 200s for four simultaneous requests on a ₹5 key as the race still being present. That diagnosis was wrong: my reservation logic was fine, the test parameters were misleading. The mock provider reported 180,000 tokens per call (so each call really cost ₹4.5), but a reservation is the worst case for `max_tokens` output, about ₹0.05 at gpt-4o-mini prices. Four reservations summed to ₹0.2 against a ₹5 budget, so all four passed correctly. Recomputing the ₹ per reservation and rerunning with a ₹0.10 budget produced the expected two 200s and two 402s. The takeaway: always check test numbers and assumptions before trusting an automated diagnosis.

A smaller one: a helper test script the AI drafted used `pkill -f 'node src/server.js'`, which matched its own shell's command line and killed the harness mid-run. Harmless, but any generated shell snippet is worth reading before running.

## One place the AI's suggestion was overridden

When discussing the initial budget check, the AI suggested starting with a naive `spent >= budget` check and documenting concurrency as "knowingly not handled" in `DECISIONS.md`. I rejected that in favour of handling it properly. The brief says the budget "must actually block, not silently pass through", and a check that N concurrent requests can all slip past is a silent pass-through under exactly the load where budgets matter. I implemented an in-memory per-key reservation map, about twelve lines, atomic because Node is single-threaded and the check-and-reserve has no `await`. Its one-process limit is stated in `DECISIONS.md` as a caveat rather than being the whole answer.

The other override was keeping the scope tight: AI assistants tend to suggest adding a cache, a router, and a dashboard. Keeping the service strictly to what the brief asks for is why it is three clean source files.

## How I kept control over the codebase

- **Secrets.** `src/config.js` reads every credential from `process.env`, defaults none of them to a real value, and fails at startup if the admin token or primary credentials are missing. `.env` is git-ignored, `.env.example` holds placeholders only, and `render.yaml` marks the three secret variables `sync: false` so they are entered in the host dashboard and never committed. A grep of the tree for `sk-` and `gsk_` returned nothing.
- **Budget logic.** The entire check is one block in `src/server.js`. It was exercised end to end against the mock provider: fresh key (200), exhausted key (402), four concurrent requests on a ₹0.10 key (two 200, two 402). The 402 body echoes `spent_inr` and `reserved_inr` so a rejection can be explained from the response alone.
- **Provider call.** `src/provider.js` is one `fetch` with `AbortSignal.timeout` and a loop over `[primary, primary, fallback]`. Three properties were checked explicitly: the caller's `model` is overwritten server-side so nobody can pick a model outside the price table; a 4xx breaks the loop so a bad request is not retried against a quota; and provider error bodies are truncated to 500 characters before being returned.
- **Verification.** Every path (401, 400, 402, 502, usage totals) was run against the mock before the docs were written, so the docs describe observed behaviour, not intended behaviour.

## Something learned from scratch

Node's built-in `node:sqlite` module, which the AI proposed instead of `better-sqlite3`. `better-sqlite3` needs a native build step that complicates Docker images; `node:sqlite` ships inside the runtime (stable since Node 22.13), so the dependency list is just Express. Its API is synchronous: `new DatabaseSync(path)`, `prepare()` returning statements with `.run()/.get()/.all()`, and `PRAGMA journal_mode = WAL` through `exec()`. That synchronicity is what makes the budget check simple, since there is no `await` between reading spend and reserving. The gotcha is the Node version floor, which is why `engines` in `package.json` and `node:24-alpine` in the Dockerfile pin it. Reference: the `node:sqlite` page in the Node.js API docs.

Second, smaller: how OpenAI-compatible providers report `usage`. Non-streaming responses always carry it; streaming responses only put it in the final chunk and only when asked for via `stream_options`. That single fact is the reason this gateway is non-streaming.
