#!/usr/bin/env bash
set -euo pipefail
BASE_URL="${1:-http://localhost:5678/webhook/lead-capture}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "Posting sample payloads to: $BASE_URL"
for name in hot warm duplicate invalid; do
  echo
  echo "=== $name ==="
  curl -sS -X POST "$BASE_URL" \
    -H 'Content-Type: application/json' \
    --data-binary "@$ROOT/sample-payloads/$name.json" || true
  echo
  sleep 1
done
