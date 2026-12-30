import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { createReadStream, existsSync, statSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import type { OrchestratorConfig } from "../config.js";
import { RcClient } from "../rc/client.js";
import { VramArbiter } from "../vram/arbiter.js";
import { JobStore } from "../store/jobs.js";
import { UserStore, hashPassword, verifyPassword, type User } from "../store/users.js";
import { ConversationStore, UPLOAD_MIMES, type Attachment, type Conversation } from "../store/conversations.js";
import { JobEventBus } from "../events.js";
import { loadInstructions } from "../instructions.js";
import { RateLimiter } from "./rateLimit.js";
import { JobPipeline } from "../pipeline.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Set when the request authenticated with a user session token. */
    authUser?: { userId: string; username: string };
    /** Set when the request authenticated with the operator (admin) token. */
    isAdmin?: boolean;
  }
}

const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function bearerToken(header: string | undefined): string {
  return header !== undefined && header.startsWith("Bearer ") ? header.slice(7) : "";
}

/** Row-level isolation: users only ever touch their own conversations. */
function ownsConversation(request: FastifyRequest, conversation: Conversation): boolean {
  if (request.isAdmin === true) return true;
  return request.authUser !== undefined && conversation.ownerId === request.authUser.userId;
}

/** Jobs of users are private; legacy admin jobs (no owner) are visible to admins only. */
function canAccessJob(request: FastifyRequest, job: { ownerId?: string }): boolean {
  if (request.isAdmin === true) return true;
  return request.authUser !== undefined && job.ownerId === request.authUser.userId;
}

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
  const users = new UserStore(path.join(rootDir, "data"));
  const conversations = new ConversationStore(path.join(rootDir, "data"));
  const bus = new JobEventBus();
  const instructions = loadInstructions(path.join(rootDir, config.router.instructions_dir));
  const pipeline = new JobPipeline(config, store, arbiter, rootDir, conversations, bus, instructions);
  // Auth brute-force guard: the GUI is reachable through a public tunnel, so the
  // credential entry points get a fixed-window per-IP limit.
  const authLimiter = new RateLimiter(10, 15 * 60_000);
  const sessionTtlMs = config.auth.session_days * 86_400_000;

  // Image uploads arrive as raw bytes: whitelisted image content types are parsed
  // straight into Buffers instead of forcing a JSON/multipart envelope on clients.
  app.addContentTypeParser(Object.keys(UPLOAD_MIMES), { parseAs: "buffer" }, (_request, body, done) => {
    done(null, body);
  });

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
    // unlock is the app's entry point - by definition it carries no credential yet.
    if (url === "/health" || url === "/" || url.startsWith("/gui") || !url.startsWith("/api/") || url === "/api/auth/unlock") return;
    const token = bearerToken(request.headers.authorization);
    // Operator token: full access (GUI bootstrap, automation, RC break-glass parity).
    if (token.length > 0 && (safeEqual(token, config.auth_token) || safeEqual(token, config.rc.token))) {
      request.isAdmin = true;
      return;
    }
    // User session token: scoped access to that user's own data.
    const session = users.resolveSession(token);
    if (session !== undefined) {
      request.authUser = session;
      return;
    }
    return reply.code(401).send({ error: "unauthorized" });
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
      /** Whether the default model accepts image attachments - the GUI hides the paperclip when false. */
      vision: config.strata.default_model_vision,
      max_upload_bytes: config.uploads.max_bytes,
      max_attachments: config.uploads.max_attachments,
    };
  });

  // ---- auth: two-step access ----------------------------------------------------
  // Step 1: the operator token unlocks the app (POST /api/auth/unlock, the only
  // unauthenticated endpoint). Step 2: users identify themselves with username/password;
  // login and register additionally require the operator token, so no account can be
  // reached or created without it. Day-to-day API calls then use the session token.
  app.post("/api/auth/unlock", async (request, reply) => {
    const key = `unlock:${request.ip}`;
    if (!authLimiter.allow(key)) return reply.code(429).send({ error: "too many attempts - try again later" });
    const body = request.body as { token?: unknown } | undefined;
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (token.length === 0 || !(safeEqual(token, config.auth_token) || safeEqual(token, config.rc.token))) {
      return reply.code(401).send({ error: "invalid access token" });
    }
    authLimiter.reset(key);
    const userCount = users.countUsers();
    return {
      ok: true,
      users_exist: userCount > 0,
      // The first account can always be created, even with registration closed:
      // a fresh install must be able to bootstrap without operator guesswork.
      allow_registration: config.auth.allow_registration || userCount === 0,
    };
  });

  app.post("/api/auth/register", async (request, reply) => {
    // The auth hook already required the operator token for this route.
    const key = `register:${request.ip}`;
    if (!authLimiter.allow(key)) return reply.code(429).send({ error: "too many attempts - try again later" });
    const userCount = users.countUsers();
    if (!config.auth.allow_registration && userCount > 0) {
      return reply.code(403).send({ error: "registration is closed on this orchestrator" });
    }
    const body = request.body as { username?: unknown; password?: unknown } | undefined;
    const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!USERNAME_RE.test(username)) {
      return reply.code(400).send({ error: "username must be 3-32 characters: letters, digits, dot, dash, underscore" });
    }
    if (password.length < config.auth.min_password_length || password.length > 128) {
      return reply.code(400).send({ error: `password must be at least ${config.auth.min_password_length} characters` });
    }
    let user: User | undefined;
    try {
      user = users.createUser(username, await hashPassword(password));
    } catch {
      // UNIQUE constraint: a concurrent registration with the same name won the race.
      user = undefined;
    }
    if (user === undefined) {
      return reply.code(409).send({ error: "username is already taken" });
    }
    authLimiter.reset(key);
    const session = users.createSession(user.id, sessionTtlMs);
    return reply.code(201).send({ token: session.token, user: { id: user.id, username: user.username } });
  });

  app.post("/api/auth/login", async (request, reply) => {
    const key = `login:${request.ip}`;
    if (!authLimiter.allow(key)) return reply.code(429).send({ error: "too many attempts - try again later" });
    const body = request.body as { username?: unknown; password?: unknown } | undefined;
    const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const user = users.findByUsername(username);
    // One generic error for unknown user and wrong password - no account enumeration.
    if (user === undefined || !(await verifyPassword(password, user.passwordHash))) {
      return reply.code(401).send({ error: "invalid username or password" });
    }
    authLimiter.reset(key);
    const session = users.createSession(user.id, sessionTtlMs);
    return { token: session.token, user: { id: user.id, username: user.username } };
  });

  app.get("/api/auth/me", async (request) => {
    if (request.authUser !== undefined) return { user: request.authUser, isAdmin: false };
    return { user: null, isAdmin: request.isAdmin === true };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    if (request.authUser === undefined) return reply.code(400).send({ error: "logout requires a user session" });
    users.deleteSession(bearerToken(request.headers.authorization));
    return { ok: true };
  });

  app.patch("/api/auth/password", async (request, reply) => {
    if (request.authUser === undefined) return reply.code(403).send({ error: "a user session is required" });
    const body = request.body as { current?: unknown; next?: unknown } | undefined;
    const current = typeof body?.current === "string" ? body.current : "";
    const next = typeof body?.next === "string" ? body.next : "";
    const user = users.findByUsername(request.authUser.username);
    if (user === undefined || !(await verifyPassword(current, user.passwordHash))) {
      return reply.code(401).send({ error: "current password is incorrect" });
    }
    if (next.length < config.auth.min_password_length || next.length > 128) {
      return reply.code(400).send({ error: `password must be at least ${config.auth.min_password_length} characters` });
    }
    users.updatePassword(user.id, await hashPassword(next));
    // Keep the presenting device logged in; drop every other session of the user.
    users.deleteOtherSessions(user.id, bearerToken(request.headers.authorization));
    return { ok: true };
  });

  app.delete("/api/auth/account", async (request, reply) => {
    if (request.authUser === undefined) return reply.code(403).send({ error: "a user session is required" });
    const body = request.body as { password?: unknown } | undefined;
    const password = typeof body?.password === "string" ? body.password : "";
    const user = users.findByUsername(request.authUser.username);
    if (user === undefined || !(await verifyPassword(password, user.passwordHash))) {
      return reply.code(401).send({ error: "password is incorrect" });
    }
    // Conversations, messages and upload files go with the account.
    conversations.deleteForUser(user.id);
    users.deleteUser(user.id);
    return { ok: true };
  });

  // ---- jobs -------------------------------------------------------------------
  // A job is either conversation-bound (the GUI chat: messages are recorded, the model
  // receives history + attachments) or standalone (prompt-only API/automation calls).
  app.post("/api/jobs", async (request, reply) => {
    const body = request.body as { prompt?: unknown; conversation_id?: unknown; attachments?: unknown } | undefined;
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    if (prompt.length > 8000) {
      return reply.code(400).send({ error: "prompt must be at most 8000 characters" });
    }

    // Attachments must exist and belong to the requester (admins may reference anyone's).
    const rawIds = Array.isArray(body?.attachments) ? body.attachments : [];
    if (rawIds.length > config.uploads.max_attachments) {
      return reply.code(400).send({ error: `at most ${config.uploads.max_attachments} attachments per message` });
    }
    const attachments: Attachment[] = [];
    for (const rawId of rawIds) {
      if (typeof rawId !== "string") return reply.code(400).send({ error: "attachments must be upload ids" });
      const upload = conversations.getUpload(rawId);
      const allowed = upload !== undefined && (request.isAdmin === true || upload.ownerId === request.authUser?.userId);
      if (!allowed) return reply.code(400).send({ error: `unknown attachment: ${rawId}` });
      if (upload !== undefined) attachments.push({ id: upload.id, name: upload.name, mime: upload.mime });
    }
    if (prompt.length === 0 && attachments.length === 0) {
      return reply.code(400).send({ error: "a message needs text or at least one attachment (prompt at most 8000 characters)" });
    }

    let conversation: Conversation | undefined;
    if (typeof body?.conversation_id === "string" && body.conversation_id.length > 0) {
      conversation = conversations.getConversation(body.conversation_id);
      if (conversation === undefined || !ownsConversation(request, conversation)) {
        return reply.code(404).send({ error: "conversation not found" });
      }
    }

    if (!(await rc.isReachable())) {
      return reply.code(503).send({ error: "control plane unavailable: RemoteControl is not answering on " + config.rc.url });
    }

    let userMessageId: string | undefined;
    if (conversation !== undefined) {
      const userMessage = conversations.addMessage(conversation.id, "user", prompt, { attachments });
      userMessageId = userMessage.id;
      // First real message titles the chat (mirrors the old client-side behaviour, now cross-device).
      if (conversation.title === "New chat" && prompt.length > 0) {
        conversations.renameConversation(conversation.id, prompt.length > 48 ? `${prompt.slice(0, 48)}…` : prompt);
      }
    }

    const job = pipeline.submit({
      prompt,
      ...(request.authUser === undefined ? {} : { ownerId: request.authUser.userId }),
      ...(conversation === undefined ? {} : { conversationId: conversation.id, userMessageId }),
      ...(attachments.length === 0 ? {} : { attachments }),
    });
    // The assistant message is created synchronously right after submit: the pipeline
    // cannot reach it before this handler finishes (its first step is a network await).
    let assistantMessageId: string | undefined;
    if (conversation !== undefined) {
      const assistantMessage = conversations.addMessage(conversation.id, "assistant", "", { jobId: job.id, state: "pending" });
      assistantMessageId = assistantMessage.id;
    }
    return reply.code(202).send({
      id: job.id,
      conversation_id: conversation?.id,
      user_message_id: userMessageId,
      assistant_message_id: assistantMessageId,
    });
  });

  app.get("/api/jobs", async (request) => {
    const query = request.query as { limit?: string };
    const limit = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 200);
    const jobs = store.list(limit);
    if (request.isAdmin === true) return { jobs };
    const userId = request.authUser?.userId;
    return { jobs: jobs.filter((job) => userId !== undefined && job.ownerId === userId) };
  });

  app.get("/api/jobs/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = store.get(id);
    if (job === undefined || !canAccessJob(request, job)) return reply.code(404).send({ error: "job not found" });
    return job;
  });

  app.delete("/api/jobs/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = store.get(id);
    if (job === undefined || !canAccessJob(request, job)) return reply.code(404).send({ error: "job not found" });
    const cancelled = pipeline.cancel(id);
    if (!cancelled) return reply.code(409).send({ error: "job cannot be cancelled (unknown, finished, or already running past its checkpoint)" });
    return { ok: true };
  });

  // ---- artifacts ---------------------------------------------------------------
  app.get("/api/jobs/:id/artifacts/:file", async (request, reply) => {
    const { id, file } = request.params as { id: string; file: string };
    const job = store.get(id);
    if (job === undefined || !canAccessJob(request, job)) return reply.code(404).send({ error: "artifact not found" });
    // Path-traversal guard: the artifact name must stay inside its job directory.
    const safeName = path.basename(file);
    const filePath = path.join(rootDir, config.results_dir, id, safeName);
    if (!filePath.startsWith(path.resolve(rootDir, config.results_dir)) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      return reply.code(404).send({ error: "artifact not found" });
    }
    const ext = path.extname(safeName).toLowerCase();
    return reply.type(MIME[ext] ?? "application/octet-stream").send(createReadStream(filePath));
  });

  // ---- job event stream (SSE) -------------------------------------------------------
  // EventSource cannot send an Authorization header, so the GUI reads this stream via
  // fetch + ReadableStream; on the wire it is plain SSE over the hijacked reply.
  app.get("/api/jobs/:id/stream", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = store.get(id);
    if (job === undefined || !canAccessJob(request, job)) return reply.code(404).send({ error: "job not found" });

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // nginx buffers proxied responses by default - this header opts this route out.
      "X-Accel-Buffering": "no",
    });
    const write = (event: unknown): void => {
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    let heartbeat: NodeJS.Timeout | undefined;
    let unsubscribe: () => void = () => {};
    const cleanup = (): void => {
      if (heartbeat !== undefined) clearInterval(heartbeat);
      unsubscribe();
      reply.raw.end();
    };
    // Snapshot first: a client connecting mid-job syncs without a second round trip.
    // "snapshot" (not "delta") so reconnecting clients replace instead of duplicate text.
    write({ type: "state", job });
    const snapshot = bus.subscribeWithSnapshot(id, write);
    unsubscribe = snapshot.unsubscribe;
    if (snapshot.accumulated.length > 0) write({ type: "snapshot", text: snapshot.accumulated });
    if (snapshot.reasoning.length > 0) write({ type: "reasoning_snapshot", text: snapshot.reasoning });
    // Already-finished jobs close immediately with their terminal event.
    if (job.state === "done") {
      write({ type: "done", job });
      cleanup();
      return;
    }
    if (job.state === "failed") {
      write({ type: "error", message: job.error ?? "job failed" });
      cleanup();
      return;
    }
    if (job.state === "cancelled") {
      write({ type: "cancelled" });
      cleanup();
      return;
    }
    // Heartbeat keeps intermediaries (nginx, the tunnel) from closing an idle stream.
    heartbeat = setInterval(() => reply.raw.write(": ping\n\n"), 15_000);
    request.raw.on("close", cleanup);
  });

  // ---- conversations (server-owned, per user) --------------------------------------
  // The GUI used to keep chats in localStorage; they now live here so the model can
  // see the conversation, images survive reloads, and every device shares one history.
  app.get("/api/conversations", async (request) => {
    // Admin token sees everything; a user session sees only its own conversations.
    return { conversations: conversations.listConversations(request.authUser?.userId ?? null) };
  });

  app.post("/api/conversations", async (request, reply) => {
    const body = request.body as { title?: unknown } | undefined;
    const ownerId = request.authUser?.userId ?? "admin";
    const conversation = conversations.createConversation(ownerId, typeof body?.title === "string" ? body.title : undefined);
    return reply.code(201).send({ conversation });
  });

  app.get("/api/conversations/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const conversation = conversations.getConversation(id);
    if (conversation === undefined || !ownsConversation(request, conversation)) {
      return reply.code(404).send({ error: "conversation not found" });
    }
    return { conversation, messages: conversations.listMessages(id) };
  });

  app.patch("/api/conversations/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const conversation = conversations.getConversation(id);
    if (conversation === undefined || !ownsConversation(request, conversation)) {
      return reply.code(404).send({ error: "conversation not found" });
    }
    const body = request.body as { title?: unknown } | undefined;
    const title = typeof body?.title === "string" ? body.title : "";
    if (!conversations.renameConversation(id, title)) {
      return reply.code(400).send({ error: "title must be a non-empty string" });
    }
    return { conversation: conversations.getConversation(id) };
  });

  app.post("/api/conversations/:id/messages", async (request, reply) => {
    const { id } = request.params as { id: string };
    const conversation = conversations.getConversation(id);
    if (conversation === undefined || !ownsConversation(request, conversation)) {
      return reply.code(404).send({ error: "conversation not found" });
    }
    const body = request.body as { role?: unknown; text?: unknown } | undefined;
    const role = body?.role === "user" || body?.role === "assistant" ? body.role : undefined;
    if (role === undefined || typeof body?.text !== "string") {
      return reply.code(400).send({ error: "role must be user|assistant and text a string" });
    }
    const message = conversations.addMessage(id, role, body.text.slice(0, 32_000));
    return reply.code(201).send({ message });
  });

  app.delete("/api/conversations/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const conversation = conversations.getConversation(id);
    if (conversation === undefined || !ownsConversation(request, conversation)) {
      return reply.code(404).send({ error: "conversation not found" });
    }
    conversations.deleteConversation(id);
    return { ok: true };
  });

  // ---- uploads (image attachments) ---------------------------------------------------
  // Raw bytes, not multipart: the content-type parser registered at startup hands the
  // handler a Buffer directly. Size is capped per route (413 on overflow).
  app.post("/api/uploads", { bodyLimit: config.uploads.max_bytes }, async (request, reply) => {
    const ownerId = request.authUser?.userId ?? "admin";
    const mime = (request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (UPLOAD_MIMES[mime] === undefined) {
      return reply.code(415).send({ error: "unsupported image type - use png, jpeg, webp or gif" });
    }
    const data = request.body;
    if (!Buffer.isBuffer(data) || data.byteLength === 0) {
      return reply.code(400).send({ error: "empty or malformed upload body" });
    }
    const query = request.query as { name?: string };
    const name = typeof query.name === "string" ? query.name : "image";
    const upload = conversations.createUpload(ownerId, name, mime, data);
    return reply.code(201).send({
      id: upload.id,
      url: `api/uploads/${upload.id}`,
      name: upload.name,
      mime: upload.mime,
      bytes: upload.bytes,
    });
  });

  app.get("/api/uploads/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const upload = conversations.getUpload(id);
    const allowed = upload !== undefined && (request.isAdmin === true || upload.ownerId === request.authUser?.userId);
    if (!allowed || !conversations.uploadExists(upload)) return reply.code(404).send({ error: "upload not found" });
    return reply.type(upload.mime).send(createReadStream(conversations.uploadPath(upload)));
  });

  app.delete("/api/uploads/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const upload = conversations.getUpload(id);
    const allowed = upload !== undefined && (request.isAdmin === true || upload.ownerId === request.authUser?.userId);
    if (!allowed) return reply.code(404).send({ error: "upload not found" });
    conversations.deleteUpload(id);
    return { ok: true };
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
    await app.register(fastifyStatic, { 
      root: webDir, 
      prefix: "/", 
      index: ["index.html"], 
      wildcard: false,
      setHeaders: (reply, path) => {
        // Don't cache HTML files during development
        if (path.endsWith('.html')) {
          reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
          reply.header('Pragma', 'no-cache');
          reply.header('Expires', '0');
        }
      }
    });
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

  app.addHook("onClose", async () => {
    store.close();
    users.close();
    conversations.close();
  });
  return app;
}