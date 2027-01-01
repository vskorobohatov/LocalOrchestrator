const SHELL_CACHE = "lo-shell-v1";
const ASSET_CACHE = "lo-assets-v1";

const KEEP_CACHES = new Set([SHELL_CACHE, ASSET_CACHE]);

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => !KEEP_CACHES.has(name)).map((name) => caches.delete(name)));
      return self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname.includes("/api/")) {
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(networkFirstShell(request));
    return;
  }
  if (url.pathname.includes("/assets/") || url.pathname.endsWith(".png")) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
    return;
  }
  if (request.destination === "style" || request.destination === "font" || url.pathname.endsWith(".webmanifest")) {
    event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
  }
});

async function networkFirstShell(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (isOwnHtml(response)) {
      cache.put(request.url, response.clone());
      return response;
    }
    const cached = await cache.match(request);
    if (cached !== undefined) {
      return cached;
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached !== undefined) {
      return cached;
    }
    return offlineStub();
  }
}

function isOwnHtml(response) {
  if (new URL(response.url).origin !== self.location.origin) {
    return false;
  }
  if (response.status < 200 || response.status >= 300) {
    return false;
  }
  const type = response.headers.get("content-type") ?? "";
  return type.includes("text/html");
}

function offlineStub() {
  return new Response(
    `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0d0f14">
<title>LocalOrchestrator</title>
<style>
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#0d0f14; color:#eceef4;
         font:15px/1.5 "IBM Plex Sans", system-ui, sans-serif; }
  main { max-width:34rem; padding:2rem 1.5rem; border:1px solid #272d3b; border-left:3px solid #ef6f5c;
         border-radius:12px; background:#14171f; }
  h1 { margin:0 0 .75rem; font-size:.95rem; letter-spacing:.08em; text-transform:uppercase; color:#ef6f5c;
       font-family:"Sora", system-ui, sans-serif; }
  p { margin:0 0 1.25rem; color:#8f95a8; }
  a { display:inline-block; padding:.5rem .9rem; border:1px solid #3b4356; border-radius:8px;
      color:#eceef4; text-decoration:none; background:#1c202b; }
</style>
<main>
  <h1>host unreachable</h1>
  <p>The orchestrator is not answering, and this app has not been opened while it was on yet.
     Start the orchestrator and reload to install the app.</p>
  <a href="./" rel="noopener">reload</a>
</main>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached !== undefined) {
    return cached;
  }
  const response = await fetch(request);
  if (response.ok) {
    cache.put(request, response.clone());
  }
  return response;
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const refresh = fetch(request)
    .then((response) => {
      if (response.ok) {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => undefined);
  const cached = await cache.match(request);
  if (cached !== undefined) {
    return cached;
  }
  const fresh = await refresh;
  if (fresh !== undefined) {
    return fresh;
  }
  return new Response("", { status: 504 });
}