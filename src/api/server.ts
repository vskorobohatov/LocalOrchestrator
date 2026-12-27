import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { createReadStream, existsSync, statSync } from "node:fs";
import type { OrchestratorConfig } from "../config.js";
import { RcClient } from "../rc/client.js";
import { VramArbiter } from "../vram/arbiter.js";
import { JobStore } from "../store/jobs.js";
import { JobPipeline } from "../pipeline.js";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export interface ServerDeps {
  config: OrchestratorConfig;
  rootDir: string;
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { config, rootDir } = deps;
  const app = Fastify({ logger: { level: "info" } });

  const rc = new RcClient(config);
  const arbiter = new VramArbiter(config, rc);
  const store = new JobStore(path.join(rootDir, "data"));
  store.recoverInterrupted();
  const pipeline = new JobPipeline(config, store, arbiter, rootDir);

  // ---- auth -----------------------------------------------------------------
  // Two accepted credentials: the orchestrator's own GUI token (ORCH_AUTH_TOKEN, injected
  // by RC from the card's gui_token secret field) and the RemoteControl break-glass token
  // (config.rc.token). The fallback exists because both tokens are 64-hex strings shown in
  // different dashboards - accepting either removes the "I copied the wrong token" trap.
  app.addHook("onRequest", async (request, reply) => {
    const url = request.url.split("?")[0] ?? "";
    // /gui/ with a trailing slash would break the GUI's relative API calls (they
    // would resolve against /gui/ instead of the service root); normalize it away.
    // "../gui" is relative on purpose: it resolves correctly both for direct access
    // (http://127.0.0.1:8094/gui/ -> /gui) and behind nginx, where the browser sits
    // at /apps/orchestrator/gui/ and an absolute path would escape the prefix.
    if (url === "/gui/") return reply.redirect("../gui", 301);
    if (url === "/health" || url === "/" || url.startsWith("/gui") || !url.startsWith("/api/")) return;
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const accepted = token.length > 0 && (token === config.auth_token || token === config.rc.token);
    if (!accepted) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  // ---- health & state --------------------------------------------------------
  app.get("/health", async () => ({ ok: true }));

  app.get("/api/state", async () => {
    // Reconcile with RC first so the header reflects reality even when the user
    // started a model manually from the dashboard. Best effort: a stale owner is
    // better than a failed state poll while RC is restarting.
    await arbiter.reconcile().catch(() => {});
    return {
      owner: arbiter.currentOwner,
      vram_used_bytes: arbiter.vramUsedBytes,
      active_job: pipeline.activeJobId,
      queue_depth: pipeline.queueDepth,
      workflows: pipeline.workflowList,
      rc_reachable: await rc.isReachable(),
    };
  });

  // ---- jobs -------------------------------------------------------------------
  app.post("/api/jobs", async (request, reply) => {
    const body = request.body as { prompt?: unknown } | undefined;
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    if (prompt.length === 0 || prompt.length > 8000) {
      return reply.code(400).send({ error: "prompt must be a non-empty string of at most 8000 characters" });
    }
    if (!(await rc.isReachable())) {
      return reply.code(503).send({ error: "control plane unavailable: RemoteControl is not answering on " + config.rc.url });
    }
    const job = pipeline.submit(prompt);
    return reply.code(202).send(job);
  });

  app.get("/api/jobs", async (request) => {
    const query = request.query as { limit?: string };
    const limit = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 200);
    return { jobs: store.list(limit) };
  });

  app.get("/api/jobs/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = store.get(id);
    if (job === undefined) return reply.code(404).send({ error: "job not found" });
    return job;
  });

  app.delete("/api/jobs/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const cancelled = pipeline.cancel(id);
    if (!cancelled) return reply.code(409).send({ error: "job cannot be cancelled (unknown, finished, or already running past its checkpoint)" });
    return { ok: true };
  });

  // ---- artifacts ---------------------------------------------------------------
  app.get("/api/jobs/:id/artifacts/:file", async (request, reply) => {
    const { id, file } = request.params as { id: string; file: string };
    // Path-traversal guard: the artifact name must stay inside its job directory.
    const safeName = path.basename(file);
    const filePath = path.join(rootDir, config.results_dir, id, safeName);
    if (!filePath.startsWith(path.resolve(rootDir, config.results_dir)) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      return reply.code(404).send({ error: "artifact not found" });
    }
    const ext = path.extname(safeName).toLowerCase();
    return reply.type(MIME[ext] ?? "application/octet-stream").send(createReadStream(filePath));
  });

  // ---- vram release --------------------------------------------------------------
  app.post("/api/vram/release", async (_request, reply) => {
    await arbiter.release();
    return reply.send({ ok: true, owner: arbiter.currentOwner });
  });

  // ---- GUI -------------------------------------------------------------------------
  // The React app builds to dist/web; serve it so / and /gui both land on the chat.
  const webDir = path.join(rootDir, "dist", "web");
  if (existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, prefix: "/", index: ["index.html"], wildcard: false });
  }
  // /gui serves the same chat page as / (the phone URL from the RC card description).
  app.get("/gui", async (_request, reply) => {
    const guiPath = path.join(webDir, "index.html");
    if (!existsSync(guiPath)) return reply.code(404).send({ error: "GUI not built - run npm run build:web" });
    return reply.type("text/html").send(createReadStream(guiPath));
  });
  // SPA fallback: behind nginx the app lives under /apps/orchestrator/, so a refresh at
  // /apps/orchestrator/chats arrives here as /chats - a client-side route with no file on
  // disk. Serve index.html for any unmatched non-API GET and let React Router resolve it.
  app.setNotFoundHandler((request, reply) => {
    const url = request.url.split("?")[0] ?? "";
    const isApiOrAsset = url.startsWith("/api/") || path.extname(url).length > 0;
    const guiPath = path.join(webDir, "index.html");
    if (isApiOrAsset || !existsSync(guiPath)) {
      return reply.code(404).send({ error: "not found" });
    }
    return reply.type("text/html").send(createReadStream(guiPath));
  });

  // Idle release timer: free the whole card after a quiet period.
  pipeline.startIdleTimer(() => {
    app.log.info("idle timeout reached - releasing VRAM");
    void arbiter.release().catch((error: unknown) => app.log.warn({ error }, "idle release failed"));
  });

  app.addHook("onClose", async () => store.close());
  return app;
}