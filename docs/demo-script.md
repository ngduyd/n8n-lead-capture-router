# 90-second demo script (no personal data)

1. (0-10s) Show repo README + workflow diagram.
2. (10-25s) Open n8n, import `workflows/lead-capture-router.demo.json`, show nodes.
3. (25-70s) Run `./scripts/demo.sh <webhook-url>`:
   - hot payload -> 200, route=hot, action=notify_sales
   - warm payload -> 200, route=warm, action=auto_reply
   - duplicate payload (same email) -> 200, duplicate=true
   - invalid payload -> 400, validation error
4. (70-90s) Show error-handler workflow JSON and explain dead-letter + alert pattern for production.
