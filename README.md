# n8n Lead Capture Router

n8n workflow that captures inbound leads, validates/dedupes them, scores intent, routes them to the right action, and logs failures to a dead-letter sheet.

Built as a practical portfolio/demo for Upwork-style automation jobs: lead capture, CRM routing, follow-up, and ops reliability.

## What this solves

Inbound leads arrive messy (missing email, duplicates, spam, mixed intent). Manual copy/paste causes slow replies and lost leads.

This workflow:
- accepts leads via webhook
- validates + normalizes fields
- dedupes by email (24h window)
- scores lead as `hot` / `warm` / `spam` (rule-based, no API key required)
- routes to the right action (CRM/sheet + notify + auto-reply)
- returns a clean webhook response
- captures failures in a dead-letter log + alert

## Demo video

- Video (diagram + request/response cases): https://github.com/ngduyd/n8n-lead-capture-router/releases/download/demo-v1/wf1-demo-real.mp4

## Demo

![Demo](docs/demo.gif)

## Workflow diagram

![Workflow diagram](docs/workflow-diagram.png)

## Workflow map

```text
Webhook (POST /lead-capture)
  -> Validate & Normalize (Code)
     -> invalid: Append Errors (Google Sheets) -> Respond 400
  -> Lookup Existing Lead (Google Sheets, by email)
  -> Dedup Check (Code, 24h)
     -> duplicate: Update Last Seen (Google Sheets) -> Respond 200 (duplicate)
  -> Score & Route (Code)
  -> Switch (hot/warm/spam)
     hot  -> Append Leads (Google Sheets) -> Notify Sales (Slack/Telegram) -> Respond 200
     warm -> Append Nurture (Google Sheets) -> Auto Reply (Gmail) -> Respond 200
     spam -> Append Spam Log (Google Sheets) -> Respond 200

Error Handler (separate workflow)
  Error Trigger -> Format Error (Code) -> Append Dead Letters (Google Sheets) -> Alert (Slack/Telegram)
```

## Repo contents

- `workflows/lead-capture-router.json` — main importable n8n workflow
- `workflows/lead-capture-router.demo.json` — demo-mode workflow (no external credentials, runnable locally)
- `workflows/error-handler.json` — dead-letter/error alert workflow
- `sample-payloads/` — test payloads (hot/warm/duplicate/invalid)
- `scripts/demo.sh` — sends sample payloads to local n8n webhook
- `scripts/render-demo-video.sh` — renders a demo-mode mp4 (no personal data)
- `docs/field-mapping.md` — form/CRM field mapping
- `docs/demo-script.md` — 90-second demo recording script

## Quick start (demo mode, no credentials)

1. Run n8n locally:
   ```bash
   docker run -it --rm --name n8n-demo -p 5678:5678 n8nio/n8n
   ```
2. Open http://localhost:5678 and create a local owner account.
3. Import `workflows/lead-capture-router.demo.json`.
4. Activate the workflow (or run via Test Webhook URL while listening).
5. Send sample payloads:
   ```bash
   ./scripts/demo.sh http://localhost:5678/webhook-test/lead-capture
   ```
   Use `/webhook/lead-capture` when the workflow is active.

The demo workflow validates, dedupes, scores, routes, and returns JSON responses without Google/Slack/Gmail credentials.

## Production setup (real credentials)

Import `workflows/lead-capture-router.json` and connect credentials in n8n UI:

- **Google Sheets OAuth2**: for Leads / Nurture / Spam / Errors / Dead_Letters tabs
- **Slack or Telegram**: for sales/ops alerts
- **Gmail OAuth2** (optional): warm-lead auto reply

> Credentials are configured inside n8n, not stored in this repo. When you wire this to your own accounts, connect credentials per node in n8n and update the sheet IDs/channels.

### Expected Google Sheet tabs

Create one spreadsheet with tabs:
- `Leads` — columns: `timestamp,lead_id,name,email,phone,company,source,message,score,status,owner`
- `Nurture` — columns: `timestamp,lead_id,name,email,source,score,next_action`
- `Spam_Log` — columns: `timestamp,lead_id,email,source,reason,raw_message`
- `Errors` — columns: `timestamp,lead_id,source,error,raw_payload`
- `Dead_Letters` — columns: `timestamp,workflow,execution_id,node,error,payload`

## Test cases

| Payload | Expected result |
|---|---|
| `hot.json` | valid, score=hot, routed to Leads + sales notify, 200 |
| `warm.json` | valid, score=warm, routed to Nurture + auto-reply, 200 |
| `duplicate.json` (same email as hot) | deduped, no duplicate notify, 200 |
| `invalid.json` | validation error logged, 400 |

## Adapt to your stack

- Replace Google Sheets node with HubSpot/Pipedrive/Airtable CRM node.
- Replace Slack with Telegram/WhatsApp/email.
- Add CRM owner assignment rules in the `Score & Route` Code node.
- Add AI classification (OpenAI/Claude) after rule-based scoring with a fallback toggle.

## Notes on reliability

- Dedup prevents double-notifying sales.
- Invalid input is rejected with a clear 400 response.
- Separate error-handler workflow captures node failures (dead-letter pattern).
- Workflow JSON is export/import friendly for versioning.
