# Base URL Fix - Orchestrator Behind nginx

## Problem
The orchestrator GUI is served at `https://snaildog.scalan.com/apps/orchestrator/` behind nginx,
but React Router had no basename. "Go Home" (`to="/"`) navigated to the domain root, which is
owned by the RemoteControl dashboard - users were bounced out of the app.

## Solution: build-time basename via VITE_APP_BASE

### 1. Router basename (web/src/router/index.tsx)
```typescript
const basename = (import.meta.env.VITE_APP_BASE ?? '').replace(/\/+$/, '');
export const router = createBrowserRouter([...], { basename });
```
All `Link to="/chats"` etc. now resolve under `/apps/orchestrator/` in production builds.

### 2. Env file (web/.env.production)
```
VITE_APP_BASE=/apps/orchestrator
```
Vite loads this automatically for `npm run build:web` (production mode). Dev server and
direct-IP builds are unaffected (basename = `/`). Documented in `.env.example`.

### 3. Type declarations (web/src/vite-env.d.ts)
Added `ImportMetaEnv` with `VITE_APP_BASE?: string` for type safety.

### 4. SPA fallback (src/api/server.ts)
A refresh at `/apps/orchestrator/chats` reaches the server as `/chats` (nginx strips the
prefix). Added `setNotFoundHandler`: unmatched non-API, non-asset GETs serve `index.html`
so React Router can resolve client-side routes. API and file requests still 404 properly.

### 5. PWA manifest (vite.config.ts, web/index.html)
- Removed hand-written `web/public/manifest.json` (root-absolute paths); the
  vite-plugin-pwa generated `manifest.webmanifest` is now linked from index.html.
- `start_url: "."` and `scope: "."` (relative) so an installed PWA launches inside
  `/apps/orchestrator/`, not at the RC dashboard root.
- Icon links in index.html made relative (`./icon-192.png`).

## Verification
- `npm run typecheck`: PASS
- `npm run build:web` / `build:server`: PASS; basename `/apps/orchestrator` confirmed baked into bundle
- Functional test (server on port 18094): all 5 checks PASS
  - `/chats`, `/settings` deep links -> 200 + index.html (SPA fallback)
  - `/` -> 200 + index.html
  - `/api/nope` -> 404 JSON (not HTML)
  - `/assets/missing.js` -> 404

## Deploy
Rebuild both and restart the orchestrator service from the RemoteControl dashboard:
```bash
npm run build
```
Existing PWA installs may need to be re-added to the home screen once (old start_url was "/").
