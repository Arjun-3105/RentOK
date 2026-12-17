# LLM Gateway

A minimal HTTP gateway in front of OpenAI-compatible LLM providers: virtual keys, per-key ₹ budgets, usage logging, retry + fallback. Node 22.13+ and Express; SQLite via Node's built-in `node:sqlite`, so there is exactly one dependency.

## Run locally

```bash
cp .env.example .env   # fill in ADMIN_TOKEN and PRIMARY_API_KEY
npm install
npm start
```

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | liveness |
| POST | `/admin/keys` | `Bearer $ADMIN_TOKEN` | create a virtual key: `{"name":"team-a","budget_inr":50}` |
| GET | `/admin/usage?key=gw_...` | `Bearer $ADMIN_TOKEN` | spend, token totals, last 20 requests |
| POST | `/v1/chat/completions` | `Bearer gw_...` | proxy a non-streaming chat completion |

## Example

```bash
# 1. mint a key
curl -X POST $GATEWAY/admin/keys -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"name":"demo","budget_inr":5}'

# 2. call the model with it (OpenAI request shape; `model` is chosen server-side)
curl -X POST $GATEWAY/v1/chat/completions -H "authorization: Bearer gw_..." \
  -H 'content-type: application/json' \
  -d '{"messages":[{"role":"user","content":"Say hi in five words."}]}'

# 3. how much has this key spent?
curl "$GATEWAY/admin/usage?key=gw_..." -H "authorization: Bearer $ADMIN_TOKEN"
```

Note: the default free primary (Nemotron 3.5 Lightning) is a reasoning model, so pass `max_tokens` of a few hundred or omit it; with a very small limit it spends the budget on reasoning and returns empty `content`.

Responses: `401` bad key, `402` budget exhausted, `400` bad body, `502` all providers failed (with the attempt list).

`scripts/smoke.sh` runs the whole flow against any deployment.

## Deploy (Render)

`render.yaml` is a Docker web service with a 1 GB disk mounted at `/data` for SQLite. Create a Blueprint from the repo, then set `ADMIN_TOKEN`, `PRIMARY_API_KEY` and `FALLBACK_API_KEY` in the dashboard (they are marked `sync: false`, so they never live in the repo). Any host that runs a Dockerfile and injects env vars works the same way.

See [DECISIONS.md](DECISIONS.md) for the reasoning and [AI-LOG.md](AI-LOG.md) for how AI was used.
