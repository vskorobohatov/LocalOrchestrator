# LocalOrchestrator

A chat-driven AI orchestrator for this machine. It receives prompts (from a phone-friendly web
GUI or the API), understands what is being asked, picks the right local tool — the **strata-v2**
language model or **ComfyUI** image generation — manages exclusive VRAM ownership between them
(24GB card: only one heavy tenant at a time), runs the job, and returns the result in the chat.

It is registered as a card in the RemoteControl dashboard (`config/services.d/orchestrator.yaml`),
so it starts and stops independently from strata-v2, ComfyUI and Steam Virtual Display.
**Steam-vd is out of scope by design: the orchestrator never addresses it.**

## How a job flows

```
prompt -> router (rules first; strata tool-calling when it is already loaded)
       -> VRAM arbiter (evict current tenant, wait for memory, start the needed service via RC API)
       -> tool adapter (strata /v1/chat/completions  |  ComfyUI /prompt -> /history -> /view)
       -> result stored in SQLite + artifacts on disk -> rendered in the chat GUI
```

- **Routing**: image-intent keywords decide for free; when strata is already up, ambiguous prompts
  go through its native OpenAI tool-calling. The router never loads a model just to route.
- **VRAM arbitration**: ownership is exclusive (`none | strata | comfyui`). Before every job the
  arbiter reconciles with RemoteControl's view of the services, so a model started manually from
  the dashboard is respected, not fought over. After an image job ComfyUI's models are unloaded
  (`POST /free`); an idle timer can release the whole card (disabled in the dev config).
- **Control plane**: strata and ComfyUI are started/stopped exclusively through the RemoteControl
  API (break-glass token), which owns the systemd scopes, health gates and model-profile fields.

## GUI

Served by the orchestrator itself at `/` and `/gui`; through the tunnel that is
`https://snaildog.scalan.com/apps/orchestrator/gui` (the RC card's access link lands on the same
chat). Mobile-first React app: token login (stored in localStorage), message list, progress chips
while models load, text answers, and generated images rendered inline (fetched with the auth
header as blob URLs). All API paths are relative so they stay inside the nginx `/apps/` prefix.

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

## Workflows (images)

Drop a ComfyUI **API-format** export into `workflows/<name>.json` (in the UI: Workflow → Export
(API); pure JSON, no comments) plus optional `workflows/<name>.yaml` metadata describing where
the prompt is injected:

```yaml
description: Generate an image from a text prompt.
prompt_slots:
  - node: "6"            # node id in the API-format graph
    fields: ["inputs", "text"]
```

Each template auto-registers as a router tool. `example.txt2img.*` is a placeholder that proves
the wiring; replace it with a real export.

## API

| Route | Notes |
| --- | --- |
| `GET /health` | no auth — the RC card health check |
| `POST /api/jobs` `{prompt}` | 202 `{id}`; serialized queue, one GPU tenant at a time |
| `GET /api/jobs/:id` | `{state, phase, tool, resultText \| resultImages, error}` |
| `GET /api/jobs` · `DELETE /api/jobs/:id` | history · cancel |
| `GET /api/state` | VRAM owner, usage, queue depth, workflows, RC reachability (reconciles first) |
| `POST /api/vram/release` | stop strata + ComfyUI to free the card (never steam-vd) |
| `GET /api/jobs/:id/artifacts/:file` | generated images (Bearer auth) |

All `/api/*` except `/health` require `Authorization: Bearer <ORCH_AUTH_TOKEN>`.

## Layout

```
src/index.ts        bootstrap: .env, config, listen, graceful shutdown
src/config.ts       zod-validated YAML config + ${ENV} expansion + .env loader
src/api/server.ts   Fastify routes, auth hook, static GUI, artifacts
src/router/         rules-first router with optional strata tool-calling stage
src/vram/arbiter.ts exclusive ownership state machine, VRAM polling, RC-driven evict/load
src/rc/client.ts    RemoteControl API client (start/stop/status with field values)
src/tools/          llm.ts (strata chat), image.ts (ComfyUI workflow runner)
src/pipeline.ts     job queue: route -> acquire -> run -> store result
src/store/jobs.ts   SQLite job history (better-sqlite3, like RemoteControl)
web/                React + Vite GUI; components own their folder and SCSS file
workflows/          ComfyUI API-format templates + prompt-slot metadata
```

## Notes and limits

- One job runs at a time; the rest queue. Cancellation stops between phases (ComfyUI-side
  interrupt is a later addition).
- Text jobs start `default_model` from the config (Inkling-2-Mini SQ-20 128K by default - a fast
  decision model that also does LLM routing whenever strata is already loaded). If the model
  decides it cannot answer the request well, it calls an `escalate` tool: the job swaps strata to
  `escalation_model` (Qwen4 by default) and re-runs the prompt there, exactly once per job.
- LLM prompt-refinement before image generation is deliberately not done in v1: it would cost
  two multi-minute model load cycles per picture.
- Jobs interrupted by an orchestrator restart are marked failed on the next start.