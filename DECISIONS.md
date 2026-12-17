# DECISIONS.md

## What I built

A single Node/Express service that proxies non-streaming chat completions to any OpenAI-compatible provider. Callers authenticate with gateway-issued `gw_` keys; each key carries a ₹ budget that is checked before every call and debited after it. Every request is logged to SQLite (key, provider, model, tokens in/out, estimated ₹ cost, latency, timestamp) and queryable via one admin endpoint. If the primary provider fails, the gateway retries once, then tries a fallback provider, then returns a clear 502.

## Development process & ownership

I designed the system architecture, defined the scope constraints, and wrote the core request lifecycle (`server.js`, `provider.js`, `db.js`, and `pricing.js`). Every major tradeoff below—choosing ₹-based budgets over token counts, using `node:sqlite` for zero-dependency synchronous checks, enforcing non-streaming for exact spend accounting, and adding an atomic in-memory reservation map for concurrency—was my call, verified end-to-end against both a local mock server and the live deployment.

## Moving parts and request lifecycle

```
client ──POST /v1/chat/completions (Bearer gw_…)──▶ Express
                                                     │
   1. lookup key in SQLite ── unknown ──▶ 401        │
   2. spent(key) + in-flight reserved ≥ budget ──▶ 402
      else reserve estimated cost in memory          │
   3. provider.chat()                                │
        primary ──fail──▶ primary (retry) ──fail──▶ fallback ──fail──▶ 502
        (4xx from provider stops immediately; only timeouts/5xx/429 move on)
   4. cost = tokens × price table × USD_INR          │
      INSERT INTO usage (sync, before responding)    │
      release in-flight reservation                  │
   5. provider JSON + {gateway:{provider,cost_inr,spent_inr,budget_inr}} ──▶ client
```

Three files do the work: `server.js` (routes, auth, budget), `provider.js` (fetch, timeout, retry/fallback), `db.js` (two tables, five prepared statements). `pricing.js` is a lookup table; `config.js` reads env.

## The most important decisions

**1. Budget in ₹ cost, not requests or tokens.**
Options: request count (trivial, but a 10-token call and a 100k-token call cost the same), tokens (closer, but input and output tokens differ 4–10× in price and models differ 50×), ₹ (what the finance team actually cares about). Picked ₹, estimated from the provider's reported `usage` and a small per-model price table. Tradeoff accepted: the price table is hand-maintained and unknown models fall to a default rate, so the number is an estimate, not an invoice. The logged tokens are exact, so cost can be recomputed later if prices change.

**2. SQLite via `node:sqlite`, not Postgres.**
Options: Postgres (proper multi-instance story, but another service to provision and secrets to manage), a hosted KV, SQLite. Picked SQLite on a persistent disk: zero dependencies, synchronous API, one file to back up, and the whole budget check runs in microseconds. Tradeoff: it pins the gateway to one instance. That is fine at this scale and is the first thing to swap when it isn't (see "one more week").

**3. Non-streaming only.**
Streaming is nicer UX, but the provider only reports `usage` in the final chunk, and some providers omit it unless asked. Non-streaming means the token counts are always present before the response goes out, so spend logging and the budget are exact and synchronous. Tradeoff: callers wait for the full completion. For a budget-enforcing gateway, correctness of the spend record mattered more than time-to-first-token.

**4. OpenAI request/response shape, with `model` chosen server-side.**
Options: invent my own schema, or mirror OpenAI's. Mirroring means any existing SDK can point at the gateway by changing `base_url` and the key, and both providers I use (OpenRouter, and Gemini through its OpenAI-compatible endpoint) speak it natively, so there is no translation layer. I deliberately ignore the caller's `model` field: the gateway, not the caller, decides which provider and model runs, which is what makes a fallback possible and keeps the price table small. Tradeoff: callers cannot pick models, and only `messages`, `temperature`, `max_tokens` are forwarded; tools, JSON mode, etc. are dropped.

**5. Synchronous usage logging.**
Options: write to the DB before responding, or queue it and respond faster. The insert is a local SQLite write, well under a millisecond, next to a provider call that takes seconds. Async logging would buy nothing measurable and would open a window where a request was served but never charged. Picked sync. Tradeoff: if the datastore were remote this would be the wrong call.

## Why enforce budgets at the gateway instead of trusting callers?

Because the caller is the party with the incentive to overspend and the least information to avoid it. A client does not know the current price table, cannot see what the other clients sharing the key have spent, and may be a bug, a retry loop, or a leaked key rather than a well-behaved program. The gateway is the one place that sees every request on every key, holds the real provider credential, and can say no before money leaves. Trusting callers turns a hard cap into a suggestion; a cap that is enforced where the spend actually happens is the only kind that survives a 3am retry storm.

## Concurrency

If two requests hit a nearly exhausted key at the same time, both read the same `spent` value and both would pass a naive check. I handled this with an in-memory reservation: when a request passes the check it adds its worst-case estimated cost (prompt length / 4 plus `max_tokens`, default 1024, at the primary's price) to an in-flight map for that key, and the check is `spent + in_flight ≥ budget`. Node is single-threaded and the check-and-reserve has no `await`, so it is atomic. I verified it with four concurrent requests on a ₹0.10 key: two got 200, two got 402.

What it does not do: the estimate is a guess, so one request can still overshoot by up to the difference between its estimate and its real cost, and the map lives in process memory, so it does not protect across multiple instances. Both are accepted; with SQLite as the datastore there is only one instance anyway.

## Fallback policy

Primary → retry primary once → fallback provider once → 502 with the list of attempts. Only timeouts, network errors, 5xx and 429 move to the next attempt; a 4xx from the provider (bad request, bad credential) returns 502 immediately because retrying cannot fix it and would waste a quota. Per-attempt timeout is 30 s. If no fallback is configured, the gateway fails fast after the retry. I chose a different provider as fallback rather than a mock model because a mock answer that looks real is worse for a caller than an honest error; the 502 body says exactly what was tried.

## What I deliberately did not build

- **Streaming.** See decision 3.
- **Tests.** The behaviour is small enough to exercise end to end with `scripts/smoke.sh`, which is what I ran against a mock provider and against the deployment. A unit test of the budget arithmetic would be the first test to add.
- **Caching.** Chat completions with temperature are rarely byte-identical, and exact-match caching changes semantics for callers who expect fresh samples. Not worth it without evidence of repeat traffic.
- **Rate limiting, key rotation, key revocation, multi-tenant admin.** The brief said simple keys; revocation is a one-line `DELETE` away when needed.
- **A UI.** `GET /admin/usage` answers "how much has key X spent".
- **Any of the stretch goals.** Core first.

## The decision I am least confident about: ignoring the caller's `model`

For: the gateway owning model choice is what makes the fallback transparent, keeps the price table tiny, and stops a caller from picking the most expensive model on a shared key. Against: it is a real feature loss. Teams usually want to pick a cheap model for classification and a capable one for generation, and an OpenAI-compatible endpoint that silently ignores `model` will surprise someone. The honest middle ground is an allow-list of models per provider with per-model prices and a per-model fallback mapping, which is about 20 more lines. I left it out to keep the budget logic obviously correct, and I would add it first if a real caller asked.

## Where it breaks, and one more week

- **One instance.** SQLite on a disk and an in-memory reservation map both assume a single process. Move the two tables to Postgres and make the budget check an `UPDATE keys SET reserved = reserved + ? WHERE spent + reserved + ? <= budget` that returns a row count.
- **Price table drift.** Prices are hand-typed. Pull them from a config file with a version, or compute cost from the provider's own billing header where available.
- **Estimate quality.** `chars / 4` is a crude token count. Use a tokenizer for the prompt side.
- **Provider-specific quirks.** I only forward three fields. Pass through the rest of the OpenAI body with a deny-list instead of an allow-list once the budget maths is unit-tested.
- **Observability.** No structured logs or metrics beyond the usage table. Add request IDs and a `/metrics` endpoint.
- **Free-tier model rate limits.** OpenRouter `:free` models return 429 when the upstream is busy (Gemma did during testing). The policy treats 429 as retryable, so traffic moves to Gemini, but a busy afternoon could push the whole budget onto the fallback's prices.
- **Free-tier host cold starts.** The free plan sleeps; the first request after idle takes several seconds. Paid plan or a keep-warm ping.
