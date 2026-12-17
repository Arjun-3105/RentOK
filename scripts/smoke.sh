#!/usr/bin/env bash
# Usage: GATEWAY=https://your-url ADMIN_TOKEN=... ./scripts/smoke.sh
set -euo pipefail
GATEWAY=${GATEWAY:-http://localhost:3000}
echo "== create key with a tiny budget"
KEY=$(curl -s -X POST "$GATEWAY/admin/keys" -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"name":"smoke","budget_inr":0.02}' | sed -E 's/.*"key":"([^"]+)".*/\1/')
echo "key=$KEY"
for i in 1 2 3 4 5; do
  echo "== request $i"
  curl -s -w ' [%{http_code}]\n' -X POST "$GATEWAY/v1/chat/completions" -H "authorization: Bearer $KEY" \
    -H 'content-type: application/json' -d '{"messages":[{"role":"user","content":"Say hi in five words."}]}' | tail -c 300
done
echo "== usage"
curl -s "$GATEWAY/admin/usage?key=$KEY" -H "authorization: Bearer $ADMIN_TOKEN"; echo
