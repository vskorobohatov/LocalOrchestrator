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
import { PluginStore, OPERATOR_PLUGIN_OWNER } from "../store/plugins.js";
import { PluginRegistry } from "../plugins/registry.js";
import { PluginError } from "../plugins/types.js";

declare module "fastify" {
  interface FastifyRequest {
    authUser?: { userId: string; username: string };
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

/** Row-level isolation: users only access their own conversations. */
function ownsConversation(request: FastifyRequest, conversation: Conversation): boolean {
  if (request.isAdmin === true) return true;
  return request.authUser !== undefined && conversation.ownerId === request.authUser.userId;
}

/** Jobs are private to their owner; admins see all jobs. */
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
  const pluginStore = new PluginStore(path.join(rootDir, "data"));
  const plugins = new PluginRegistry(config, pluginStore);
  const pipeline = new JobPipeline(config, store, arbiter, rootDir, conversations, bus, instructions, plugins, app.log);
  const authLimiter = new RateLimiter(10, 15 * 60_000);
  const sessionTtlMs = config.auth.session_days * 86_400_000;

  app.addContentTypeParser(Object.keys(UPLOAD_MIMES), { parseAs: "buffer" }, (_request, body, done) => {
    done(null, body);
  });

  app.addHook("onRequest", async (request, reply) => {
    const url = request.url.split("?")[0] ?? "";
    if (url === "/gui/") return reply.redirect("../gui", 301);
    if (url === "/health" || url === "/" || url.startsWith("/gui") || !url.startsWith("/api/") || url === "/api/auth/unlock") return;
    const token = bearerToken(request.headers.authorization);
    if (token.length > 0 && (safeEqual(token, config.auth_token) || safeEqual(token, config.rc.token))) {
      request.isAdmin = true;
      return;
    }
    const session = users.resolveSession(token);
    if (session !== undefined) {
      request.authUser = session;
      return;
    }
    return reply.code(401).send({ error: "unauthorized" });
  });

  app.get("/health", async () => ({ ok: true }));

  app.get("/api/state", async () => {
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
      allow_registration: config.auth.allow_registration || userCount === 0,
    };
  });

  app.post("/api/auth/register", async (request, reply) => {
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
    conversations.deleteForUser(user.id);
    users.deleteUser(user.id);
    return { ok: true };
  });

  app.post("/api/jobs", async (request, reply) => {
    const body = request.body as { prompt?: unknown; conversation_id?: unknown; attachments?: unknown } | undefined;
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    if (prompt.length > 8000) {
      return reply.code(400).send({ error: "prompt must be at most 8000 characters" });
    }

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

  app.get("/api/jobs/:id/artifacts/:file", async (request, reply) => {
    const { id, file } = request.params as { id: string; file: string };
    const job = store.get(id);
    if (job === undefined || !canAccessJob(request, job)) return reply.code(404).send({ error: "artifact not found" });
    const safeName = path.basename(file);
    const filePath = path.join(rootDir, config.results_dir, id, safeName);
    if (!filePath.startsWith(path.resolve(rootDir, config.results_dir)) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      return reply.code(404).send({ error: "artifact not found" });
    }
    const ext = path.extname(safeName).toLowerCase();
    return reply.type(MIME[ext] ?? "application/octet-stream").send(createReadStream(filePath));
  });

  app.get("/api/jobs/:id/stream", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = store.get(id);
    if (job === undefined || !canAccessJob(request, job)) return reply.code(404).send({ error: "job not found" });

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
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
    write({ type: "state", job });
    const snapshot = bus.subscribeWithSnapshot(id, write);
    unsubscribe = snapshot.unsubscribe;
    if (snapshot.accumulated.length > 0) write({ type: "snapshot", text: snapshot.accumulated });
    if (snapshot.reasoning.length > 0) write({ type: "reasoning_snapshot", text: snapshot.reasoning });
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
    heartbeat = setInterval(() => reply.raw.write(": ping\n\n"), 15_000);
    request.raw.on("close", cleanup);
  });

  app.get("/api/conversations", async (request) => {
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

  app.post("/api/vram/release", async (_request, reply) => {
    await arbiter.release();
    return reply.send({ ok: true, owner: arbiter.currentOwner });
  });

  /** Every credential acts on its own plugin state; the operator token gets its own bucket. */
  function pluginOwnerOf(request: FastifyRequest): string {
    return request.authUser?.userId ?? OPERATOR_PLUGIN_OWNER;
  }

  app.get("/api/plugins", async (request) => ({
    plugins: plugins.describeAll(pluginOwnerOf(request)),
  }));

  app.patch("/api/plugins/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (plugins.get(id) === undefined) return reply.code(404).send({ error: "unknown plugin" });

    const body = request.body as { enabled?: unknown } | undefined;
    if (typeof body?.enabled !== "boolean") return reply.code(400).send({ error: "enabled must be a boolean" });

    const owner = pluginOwnerOf(request);
    plugins.setEnabled(owner, id, body.enabled);
    app.log.info({ plugin: id, enabled: body.enabled, owner }, "plugin state changed");
    return { plugins: plugins.describeAll(owner) };
  });

  app.post("/api/plugins/:id/test", async (request, reply) => {
    const { id } = request.params as { id: string };
    const plugin = plugins.get(id);
    if (plugin === undefined) return reply.code(404).send({ error: "unknown plugin" });

    const body = request.body as { query?: unknown } | undefined;
    const query = typeof body?.query === "string" && body.query.trim().length > 0 ? body.query.trim() : "current stable Node.js version";
    try {
      const result = await plugin.execute("web_search", { query, limit: 3 }, { signal: AbortSignal.timeout(60_000) });
      return { ok: true, summary: result.summary ?? "", preview: result.text.slice(0, 1200) };
    } catch (error) {
      const message = error instanceof PluginError ? error.message : "the plugin test failed";
      app.log.warn({ plugin: id, err: message }, "plugin test failed");
      return reply.code(502).send({ ok: false, error: message });
    }
  });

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
    pluginStore.close();
  });
  return app;
}