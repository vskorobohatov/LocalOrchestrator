# LocalOrchestrator

A chat-driven AI orchestrator for this machine. It receives prompts from a phone-friendly web GUI,
picks the right local tool — the **strata-v2** language model or **ComfyUI** image generation —
manages exclusive VRAM ownership between them (24GB card: only one heavy tenant at a time),
streams answers as they are written, and keeps every conversation server-side, per user account.

It is registered as a card in the RemoteControl dashboard (`config/services.d/orchestrator.yaml`),
so it starts and stops independently from strata-v2, ComfyUI and Steam Virtual Display.
**Steam-vd is out of scope by design: the orchestrator never addresses it.**

## How a job flows

```
prompt + attachments + conversation history
   -> one strata chat completion - the answering call IS the routing call
      (tools + service docs come from instructions/*.md)
   -> the model decides:
        plain text ......... answer, streamed token-by-token to the GUI over SSE
        image_* tool ....... VRAM arbiter switches the card to ComfyUI, workflow runs,
                             live sampler-step progress + ETA stream to the GUI
        escalate tool ...... the job re-runs once on the more capable profile
   -> result stored in SQLite (jobs, conversations, messages) and served to the GUI
```

- **Routing by meaning, not keywords**: the `instructions/` directory holds one markdown file per
  service documenting what it does, its parameters, and when to use it. The model reads these as
  its tool documentation and picks a service semantically - which works in any user language.
- **VRAM arbitration**: ownership is exclusive (`none | strata | comfyui`). Before every job the
  arbiter reconciles with RemoteControl's view of the services, so a model started manually from
  the dashboard is respected, not fought over. An image job switches the card (strata is evicted);
  after it ComfyUI's models are unloaded (`POST /free`); an idle timer can release the whole card.
- **Control plane**: strata and ComfyUI are started/stopped exclusively through the RemoteControl
  API (break-glass token), which owns the systemd scopes, health gates and model-profile fields.
- **Streaming**: text deltas, phase changes, sampler progress and terminal events flow over
  `GET /api/jobs/:id/stream` (SSE). Reconnecting mid-job replays a text snapshot, so a dropped
  connection or a page reload never duplicates or loses content.

## Access & accounts

Two-step by design:

1. **Operator token** (`ORCH_AUTH_TOKEN`, injected by RemoteControl from the card's secret field)
   unlocks the app. It is the only credential that can reach the login/register forms, and login
   and register both re-present it - no account is reachable or creatable without it.
2. **User accounts** - username + password (salted scrypt via native Node crypto, no dependency),
   hashed session tokens in SQLite with rolling expiry. Conversations and attachments belong to an
   account and follow the user across devices.

Notes:
- The **first account can always be created** (fresh-install bootstrap), even when
  `auth.allow_registration` is `false`; that flag then closes registration for everyone else.
- The operator token stays a full-access API credential - automation and scripts can keep using it.
- Credential endpoints (unlock/login/register) are rate-limited per IP; failures are generic
  (no account enumeration).
- Changing a password revokes every other session; deleting an account cascade-deletes its
  conversations, messages and upload files.

## GUI

Served by the orchestrator itself at `/` and `/gui`; through the tunnel that is
`https://snaildog.scalan.com/apps/orchestrator/gui` (the RC card's access link lands on the same
chat). Mobile-first React app: two-step login (token -> account), server-synced conversation list,
streaming markdown answers with code-copy buttons, an attachment composer (paperclip / clipboard
paste / drag-and-drop, per-file and per-message caps from the config), image-generation progress
cards with step counts and ETA, a Stop button that aborts the stream instantly, and account
management (change password, sign out, delete account) in Settings. Generated images and uploads
are fetched with the auth header as blob URLs, so they survive reloads. All API paths are relative
so they stay inside the nginx `/apps/` prefix. Legacy localStorage chats are imported once, on
first login into an empty account (text only - the old blob-URL images cannot be resurrected).

## Setup

```bash
cp .env.example .env          # fill in ORCH_AUTH_TOKEN and RC_API_TOKEN
cp config/config.yaml.example config/config.yaml
npm install
npm run build                 # server (tsc) + GUI (vite -> dist/web)
npm start                     # http://127.0.0.1:8094
```

**The strata API key is managed in RemoteControl, not here.** The orchestrator card carries an
`api_key` secret field ("Strata API key") — the same pattern as the strata-v2 card's own key.
RC stores it in its keystore (`PUT /api/services/orchestrator/secret`) and injects it as
`STRATA_API_KEY` into the scope environment at start; it never appears in argv or in this
project's `.env`. Edit it from the dashboard's orchestrator card; a running service keeps the
value it was spawned with, so changes apply at the next start. If the stored secret is missing
or cleared, the service refuses to boot with a message pointing here instead of failing every
job with a 401. Note: RC has no cross-service secret sharing — when rotating the strata key,
update **both** the strata-v2 card and the orchestrator card.

In production it runs as the RemoteControl card `orchestrator` (start/stop from the dashboard).
The `.env` values win over inherited environment: RC scopes inherit RC's whole process
environment, which can carry stale secrets — `loadDotEnv` overwrites on purpose (which is also
why `STRATA_API_KEY` must stay out of `.env`: it would shadow the RC-injected value).

## Instructions (the model's service documentation)

`instructions/` contains one markdown file per capability, written FOR the model:

| File | Describes |
| --- | --- |
| `general.md` | orchestration rules: decide by meaning, answer in the user's language, when to call a tool, when to escalate |
| `text.md` | the direct-answer service (strata) |
| `image-<workflow>.md` | one image workflow, referenced from its YAML meta (`instructions:` field) |

At job time the router inlines them into the system prompt and derives one OpenAI tool per image
workflow. Edit the files to change what the model knows — no code changes (workflows load at start).

## Workflows (images)

Drop a ComfyUI **API-format** export into `workflows/<name>.json` (in the UI: Workflow → Export
(API); pure JSON, no comments) plus optional `workflows/<name>.yaml` metadata:

```yaml
description: Edit a photo according to the instruction.
instructions: image-edit.md        # optional model-facing doc in instructions/
accepts_input_images: true         # image2image: receives user attachments
prompt_slots:                      # where the prompt is injected
  - node: "6"
    fields: ["inputs", "text"]
image_slots:                       # where uploaded attachment names are injected
  - node: "12"
    fields: ["inputs", "image"]
```

Each template auto-registers as a router tool. Workflows with `accepts_input_images: true` also
get a `use_attachments` parameter: when the user attaches photos and asks for an edit, the model
sets it and the orchestrator uploads the attachments through ComfyUI's `/upload/image` and injects
them into the `image_slots`. While a job runs, sampler progress streams from ComfyUI's WebSocket
(`/ws`) into the GUI as a step bar with an estimated time remaining.

## Plugins

Plugins add tools the model can call while answering, beyond images and escalation. Each one is a
class in `src/plugins/` registered in `PluginRegistry`; the GUI's **Plugins** screen lists whatever
the registry reports, so adding a plugin needs no UI change.

| Plugin | Tools | What it does |
| --- | --- | --- |
| `web-search` | `web_search`, `web_fetch` | Searches the web and reads pages as markdown through Firecrawl, so answers can use current events, prices, specs and docs instead of training-data guesses. |

- **Per account, off by default.** Each user enables plugins for themselves; state lives in SQLite
  keyed by `(user_id, plugin)`, so one account's choice never affects another's jobs. A fresh install
  and every new account start with plugins off, so nothing reaches the network unasked. The operator
  token has its own bucket.
- **Anyone signed in can change their own.** `PATCH /api/plugins/:id` acts on the calling account —
  no operator token needed. Unauthenticated requests are still rejected.
- **No key required.** Firecrawl serves a free keyless tier for `/search`, `/scrape` and `/parse`, so
  the plugin works immediately with no account. Keyless is capped **per IP address per day** (both a
  request count and a credit total); setting `FIRECRAWL_API_KEY` in `.env` lifts that to your plan's
  limits. The Plugins screen states which mode is active.
- **Bounded and non-blocking.** At most two plugin rounds per job, results capped by
  `plugins.firecrawl.max_results` / `max_page_chars`, and a search never re-enters VRAM arbitration —
  the job already holds the card, so a lookup only waits on the network. A failed or rate-limited
  search degrades to a plain answer instead of failing the job; the model is told it could not verify
  online.

## API

| Route | Notes |
| --- | --- |
| `GET /health` | no auth — the RC card health check |
| `POST /api/auth/unlock` `{token}` | validates the operator token; the only unauthenticated API route |
| `POST /api/auth/login` / `register` | operator token required; mints a session |
| `GET /api/auth/me` · `POST /api/auth/logout` | identity · end session |
| `PATCH /api/auth/password` · `DELETE /api/auth/account` | change password (revokes other sessions) · delete account + data |
| `GET` / `POST /api/conversations` | list · create |
| `GET` / `PATCH` / `DELETE /api/conversations/:id` | fetch with messages · rename · delete (cascades uploads) |
| `POST /api/conversations/:id/messages` | append a message (used by the legacy-chat import) |
| `POST /api/uploads?name=` | raw image bytes (png/jpeg/webp/gif, capped by `uploads.max_bytes`) |
| `GET` / `DELETE /api/uploads/:id` | serve · delete an upload |
| `POST /api/jobs` `{prompt?, conversation_id?, attachments?}` | 202 `{id, assistant_message_id, ...}`; text or attachments required |
| `GET /api/jobs/:id/stream` | SSE: `state` / `snapshot` / `delta` / `reset` / `progress` / `done` / `error` / `cancelled` |
| `GET /api/jobs` · `GET` / `DELETE /api/jobs/:id` | history · cancel |
| `GET /api/state` | VRAM owner/usage, queue depth, workflows, `vision`, upload limits, RC reachability |
| `GET /api/plugins` | plugin catalogue with this account's enable/key state |
| `PATCH /api/plugins/:id` `{enabled}` | enable/disable a plugin for the calling account |
| `POST /api/plugins/:id/test` `{query?}` | run one real search to verify the plugin |
| `POST /api/vram/release` | stop strata + ComfyUI to free the card (never steam-vd) |
| `GET /api/jobs/:id/artifacts/:file` | generated images |

All `/api/*` except `/health` and `/api/auth/unlock` require `Authorization: Bearer <token>` —
a user session token or the operator token (full access).

## Layout

```
src/index.ts        bootstrap: .env, config, listen, graceful shutdown
src/config.ts       zod-validated YAML config + ${ENV} expansion + .env loader
src/api/server.ts   Fastify routes: auth, conversations, uploads, jobs, SSE stream, artifacts
src/api/rateLimit.ts fixed-window limiter for credential endpoints
src/instructions.ts loader for the instructions/ service documentation
src/router/         builds tool definitions + system prompt from instructions & workflows
src/plugins/        plugin foundation: types.ts (contract), registry.ts (catalogue + enable state),
                    webSearch.ts (Firecrawl search/scrape)
src/vram/arbiter.ts exclusive ownership state machine, VRAM polling, RC-driven evict/load
src/rc/client.ts    RemoteControl API client (start/stop/status with field values)
src/tools/          llm.ts (streaming strata chat + vision parts), image.ts (ComfyUI runner,
                    i2i uploads, WebSocket progress)
src/pipeline.ts     single-pass job queue: acquire -> chat-with-tools -> answer/image/escalate,
                    with bounded plugin tool rounds between chat and answer
src/events.ts       per-job pub/sub with text accumulator (SSE snapshot/replay)
src/store/          SQLite: jobs.ts, users.ts (scrypt + sessions), conversations.ts, plugins.ts
web/                React + Vite GUI; components own their folder and SCSS file
instructions/       markdown service documentation for the model
workflows/          ComfyUI API-format templates + prompt/image-slot metadata
```

## Notes and limits

- One job runs at a time; the rest queue. Stop/cancel tears down the strata stream within ~0.5s;
  ComfyUI-side interrupt is still between-phase only.
- Model context: the last `context.max_history_messages` messages; attached images are re-sent as
  vision input for the last two user turns only (older ones stay GUI-visible).
- Single-pass routing means an image request on a cold card first loads strata (the deciding
  model), then switches to ComfyUI — a few minutes on first start, inherent to "the model decides".
- Text jobs start `default_model` (Qwen4-35B-A3B GSQ-RCO Q3_K_XXS 512K — vision-capable; it also
  does the tool-calling). `escalate` re-runs the job once on `escalation_model` (Qwen4 UD-Q8_K_XL
  1M by default); any text streamed before an escalation is discarded and replayed by the
  stronger model.
- Jobs or messages interrupted by an orchestrator restart are marked failed on the next start.
- Streaming behind nginx needs no extra config: the SSE route sends `X-Accel-Buffering: no` and
  a 15s heartbeat, but a proxy with an aggressive read timeout (<15s) would still drop idle streams.