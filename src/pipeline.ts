import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { OrchestratorConfig } from "./config.js";
import type { Job, JobStore } from "./store/jobs.js";
import type { Attachment, ConversationStore, MessageState } from "./store/conversations.js";
import type { VramArbiter } from "./vram/arbiter.js";
import type { JobEventBus } from "./events.js";
import type { InstructionSet } from "./instructions.js";
import { buildSystemPrompt, buildTools, workflowForToolName } from "./router/index.js";
import { runChatCompletion, type ChatLogger, type ChatMessage, type ChatResult, type ContentPart } from "./tools/llm.js";
import { loadWorkflows, runImageJob, workflowNames, type WorkflowTemplate } from "./tools/image.js";
import type { PluginRegistry } from "./plugins/registry.js";
import { OPERATOR_PLUGIN_OWNER } from "./store/plugins.js";
import { PluginError } from "./plugins/types.js";

/** Most plugin tool rounds per job: enough for search-then-read, bounded so a confused
 *  model cannot loop on the network and burn Firecrawl credits. */
const MAX_PLUGIN_ROUNDS = 2;

/** Mime types for generated image artifacts. */
const GENERATED_MIMES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** Rough token cost of one image part. */
const IMAGE_TOKEN_COST = 1_500;

export interface JobInput {
  prompt: string;
  ownerId?: string;
  conversationId?: string;
  userMessageId?: string;
  attachments?: Attachment[];
}

type JobPatch = Partial<Pick<Job, "state" | "phase" | "tool" | "workflow" | "model" | "escalated" | "resultText" | "resultImages" | "error" | "startedAt" | "finishedAt">>;

/** Single-pass job pipeline: one strata call carries context, system prompt, and tools. */
export class JobPipeline {
  private readonly workflows: WorkflowTemplate[];
  private active: string | null = null;
  private readonly queue: string[] = [];
  private draining = false;

  constructor(
    private readonly config: OrchestratorConfig,
    private readonly store: JobStore,
    private readonly arbiter: VramArbiter,
    private readonly rootDir: string,
    private readonly conversations: ConversationStore,
    private readonly bus: JobEventBus,
    private readonly instructions: InstructionSet,
    private readonly plugins: PluginRegistry,
    private readonly logger?: ChatLogger,
  ) {
    this.workflows = loadWorkflows(path.join(rootDir, "workflows"));
  }

  get workflowList(): string[] {
    return workflowNames(this.workflows);
  }

  get activeJobId(): string | null {
    return this.active;
  }

  get queueDepth(): number {
    return this.queue.length;
  }

  /** Accept a job and kick the pump; returns immediately with the queued job. */
  submit(input: JobInput): { id: string } {
    const job = this.store.create(input);
    this.queue.push(job.id);
    void this.pump();
    return { id: job.id };
  }

  cancel(id: string): boolean {
    const job = this.store.get(id);
    if (job === undefined) return false;
    if (job.state === "queued") {
      const index = this.queue.indexOf(id);
      if (index >= 0) this.queue.splice(index, 1);
      this.store.update(id, { state: "cancelled", phase: "cancelled", finishedAt: Date.now() });
      this.bus.publish(id, { type: "cancelled" });
      this.settleMessage(job, { state: "cancelled" });
      return true;
    }
    if (this.active === id && ["routing", "acquiring", "running"].includes(job.state)) {
      this.store.update(id, { state: "cancelled", phase: "cancel requested", finishedAt: Date.now() });
      return true;
    }
    return false;
  }

  private isCancelled(id: string): boolean {
    return this.store.get(id)?.state === "cancelled";
  }

  private async pump(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0 && this.active === null) {
        const id = this.queue.shift()!;
        this.active = id;
        try {
          await this.execute(id);
        } catch (error) {
          // Cancelled jobs are announced by execute()'s finally block - only real
          // failures are handled here.
          if (!this.isCancelled(id)) {
            const message = error instanceof Error ? error.message : String(error);
            const failed = this.store.get(id);
            this.logger?.error(
              {
                jobId: id,
                conversationId: failed?.conversationId,
                ownerId: failed?.ownerId,
                phase: failed?.phase,
                model: failed?.model,
                workflow: failed?.workflow,
                prompt: (failed?.prompt ?? "").slice(0, 200),
                attachments: failed?.attachments?.length ?? 0,
                err: error instanceof Error ? error.stack ?? error.message : String(error),
              },
              "job failed",
            );
            this.store.update(id, { state: "failed", phase: "failed", error: message, finishedAt: Date.now() });
            if (failed !== undefined) this.settleMessage(failed, { state: "failed", error: message });
            this.bus.publish(id, { type: "error", message });
          }
        } finally {
          this.active = null;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private async execute(id: string): Promise<void> {
    const job = this.store.get(id);
    if (job === undefined || job.state === "cancelled") return;

    // One controller for the whole job: the watcher aborts any in-flight strata
    // stream or ComfyUI wait loop within 500ms of a cancel request.
    const abort = new AbortController();
    const cancelWatcher = setInterval(() => {
      if (this.isCancelled(id)) abort.abort();
    }, 500);

    /** Store update + snapshot to stream subscribers, in one step. */
    const mark = (patch: JobPatch): void => {
      this.store.update(id, patch);
      const current = this.store.get(id);
      if (current !== undefined) this.bus.publish(id, { type: "state", job: current });
    };

    try {
      await this.arbiter.runExclusive(async () => {
        if (this.isCancelled(id)) return;
        mark({ state: "acquiring", phase: "preparing the language model (may take minutes on first start)", startedAt: Date.now() });
        await this.arbiter.acquire("strata", this.config.strata.default_model);
        if (this.isCancelled(id)) return;

        const messages = await this.buildMessages(job);
        mark({ state: "routing", phase: "understanding the request" });

        let escalated = false;
        // Plugins are scoped to the account that owns the job; operator-token jobs get
        // their own bucket rather than sharing one with any user.
        const pluginOwner = job.ownerId ?? OPERATOR_PLUGIN_OWNER;
        let result = await this.runPluginRounds(id, messages, { allowEscalation: true, abort, mark, pluginOwner });

        if (result.toolCall !== undefined && result.toolCall.name === "escalate") {
          // Exactly one escalation per job: swap the card to the capable profile and re-run.
          // Text streamed before the escalate call came from the weaker model - drop it.
          this.bus.publish(id, { type: "reset" });
          const rawReason = result.toolCall.arguments.reason;
          const reason = typeof rawReason === "string" && rawReason.trim().length > 0 ? rawReason : "no reason given";
          mark({ phase: `escalating to ${this.config.strata.escalation_model}: ${reason}` });
          await this.arbiter.acquire("strata", this.config.strata.escalation_model);
          if (this.isCancelled(id)) return;
          mark({ phase: "thinking on the escalated model" });
          escalated = true;
          result = await this.runPluginRounds(id, messages, { allowEscalation: false, abort, mark, pluginOwner });
        }

        const finishText = (answer: ChatResult): void => {
          // A cancel landing in the watcher's polling window must not be overwritten
          // by a completion that raced ahead of the abort.
          if (this.isCancelled(id)) return;
          mark({ state: "done", phase: "done", tool: "text", model: answer.model, escalated, resultText: answer.text, finishedAt: Date.now() });
          // Settle the message BEFORE announcing: clients react to the event by reading
          // the conversation, and must never see the pre-settlement state.
          this.settleMessage(job, { text: answer.text, state: "done" });
          const final = this.store.get(id);
          if (final !== undefined) this.bus.publish(id, { type: "done", job: final });
        };

        if (result.toolCall === undefined) {
          finishText(result);
          return;
        }

        const workflow = workflowForToolName(this.workflows, result.toolCall.name);
        if (workflow === null) {
          // A hallucinated tool name: keep whatever text the model produced, else fail loudly.
          if (result.text.trim().length > 0) {
            finishText(result);
            return;
          }
          throw new Error(`the model requested an unknown tool "${result.toolCall.name}"`);
        }

        // The prompt the model wrote for the tool wins; the raw user text is the fallback.
        const argPrompt = result.toolCall.arguments.prompt;
        const imagePrompt = typeof argPrompt === "string" && argPrompt.trim().length > 0 ? argPrompt : job.prompt;
        const useAttachments =
          result.toolCall.arguments.use_attachments === true && workflow.acceptsInputImages && (job.attachments?.length ?? 0) > 0;

        // Edit source: images attached to this message when asked for; otherwise - when the
        // workflow accepts input images and nothing is attached - the most recent generated
        // image of the conversation, so "edit that picture" works without a re-upload.
        let inputImages = useAttachments ? this.readAttachmentImages(job.attachments ?? []) : [];
        if (inputImages.length === 0 && workflow.acceptsInputImages && job.conversationId !== undefined) {
          const lastGenerated = this.lastGeneratedImages(job.conversationId);
          if (lastGenerated !== null) inputImages = this.readGeneratedImages(lastGenerated);
        }

        mark({ state: "acquiring", tool: "image", workflow: workflow.name, phase: "preparing ComfyUI (may take minutes on first start)" });
        // The card is exclusive: acquiring ComfyUI evicts strata.
        await this.arbiter.acquire("comfyui");
        if (this.isCancelled(id)) return;
        mark({ state: "running", phase: "generating the image" });

        const imageResult = await runImageJob(this.config, workflow, imagePrompt, id, this.rootDir, {
          ...(inputImages.length > 0 ? { inputImages } : {}),
          signal: abort.signal,
          onProgress: (progress) => this.bus.publish(id, { type: 'progress', ...progress }),
        });
        if (this.config.comfyui.free_after_job) await this.arbiter.freeComfyModels();
        if (this.isCancelled(id)) return;
        mark({ state: "done", phase: "done", resultImages: imageResult.images, finishedAt: Date.now() });
        // Any text the model streamed before calling the tool is kept as a preamble.
        this.settleMessage(job, { text: result.text, images: imageResult.images, state: "done" });
        const final = this.store.get(id);
        if (final !== undefined) this.bus.publish(id, { type: "done", job: final });
      });
    } finally {
      clearInterval(cancelWatcher);
      // Cancelled jobs are announced exactly once, here - whether they unwound
      // through an abort or returned early at a checkpoint.
      if (this.isCancelled(id)) {
        this.settleMessage(job, { state: "cancelled" });
        this.bus.publish(id, { type: "cancelled" });
      }
    }
  }


  private async runChat(
    id: string,
    messages: ChatMessage[],
    options: { allowEscalation: boolean; abort: AbortController; pluginOwner: string },
  ): Promise<ChatResult> {
    return runChatCompletion(this.config, {
      messages,
      tools: buildTools(this.workflows, options.allowEscalation, this.plugins.toolDefinitions(options.pluginOwner)),
      signal: options.abort.signal,
      onDelta: (chunk) => this.bus.publish(id, { type: "delta", text: chunk }),
      onReasoningDelta: (chunk) => this.bus.publish(id, { type: "reasoning_delta", text: chunk }),
      logger: this.logger,
    });
  }

  /**
   * Run enabled-plugin tool calls until the model answers with text.
   *
   * Plugins are resolved against `pluginOwner`, so a job only ever sees the tools its own
   * account enabled. The GPU is already held by this job, so no arbitration happens here -
   * a search only waits on the network. A failing plugin degrades to a plain answer instead
   * of sinking the job: the model is told the lookup failed and answers from its own knowledge.
   */
  private async runPluginRounds(
    id: string,
    messages: ChatMessage[],
    options: { allowEscalation: boolean; abort: AbortController; mark: (patch: JobPatch) => void; pluginOwner: string },
  ): Promise<ChatResult> {
    let result = await this.runChat(id, messages, {
      allowEscalation: options.allowEscalation,
      abort: options.abort,
      pluginOwner: options.pluginOwner,
    });
    const conversation: ChatMessage[] = [...messages];

    for (let round = 0; round < MAX_PLUGIN_ROUNDS; round++) {
      const call = result.toolCall;
      if (call === undefined) return result;
      // escalate and image tools are handled by the caller, not here.
      if (call.name === "escalate" || workflowForToolName(this.workflows, call.name) !== null) return result;

      const plugin = this.plugins.resolveTool(options.pluginOwner, call.name);
      if (plugin === undefined) return result;

      let outcome: { text: string };
      try {
        options.mark({ phase: `using the ${plugin.descriptor.name} plugin` });
        const performed = await plugin.execute(call.name, call.arguments, {
          signal: options.abort.signal,
          onProgress: (message) => options.mark({ phase: message }),
        });
        outcome = { text: performed.text };
      } catch (error) {
        const reason = error instanceof PluginError ? error.message : "the plugin failed";
        this.logger?.warn({ jobId: id, tool: call.name, err: reason }, "plugin tool call failed");
        conversation.push(
          { role: "assistant", content: result.text, tool_calls: [{ id: `call_${round}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] },
          { role: "tool", content: `${call.name} failed: ${reason}. Answer from your own knowledge and note that you could not verify it online.`, tool_call_id: `call_${round}` },
        );
        options.mark({ phase: "answering without the plugin" });
        return this.runChat(id, conversation, { allowEscalation: false, abort: options.abort, pluginOwner: options.pluginOwner });
      }

      conversation.push(
        { role: "assistant", content: result.text, tool_calls: [{ id: `call_${round}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] },
        { role: "tool", content: outcome.text, tool_call_id: `call_${round}` },
      );
      result = await this.runChat(id, conversation, {
        allowEscalation: options.allowEscalation,
        abort: options.abort,
        pluginOwner: options.pluginOwner,
      });
    }

    return result;
  }

  /** Write the final state into the conversation's assistant message (no-op for standalone jobs). */
  private settleMessage(
    job: Job,
    patch: { text?: string; images?: Array<{ file: string; url: string }>; state: MessageState; error?: string },
  ): void {
    if (job.conversationId === undefined) return;
    const assistant = this.conversations
      .listMessages(job.conversationId)
      .find((message) => message.role === "assistant" && message.jobId === job.id);
    if (assistant === undefined) return;
    this.conversations.updateMessage(assistant.id, patch);
  }

  /**
   * The full model context: instruction-driven system prompt, then the conversation
   * history (text for every retained message; attachments and generated images only
   * for the most recent turns, because re-sending every historical image would explode
   * the context), then the current message with its attachments as vision parts.
   * Replayed generated images travel in a synthetic user message - the backend only
   * accepts image content on user/tool messages.
   * Finally the whole prompt is compacted to fit the configured token budget: oldest
   * history drops first, then image parts are shed (newest kept).
   */
  private async buildMessages(job: Job): Promise<ChatMessage[]> {
    const pluginOwner = job.ownerId ?? OPERATOR_PLUGIN_OWNER;
    const systemPrompt = buildSystemPrompt(this.instructions, this.workflows, this.plugins.instructions(pluginOwner));
    const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }];
    const vision = this.config.strata.default_model_vision;

    if (job.conversationId !== undefined) {
      const history = this.conversations
        .listMessages(job.conversationId)
        .filter((message) => message.state === "done" && message.id !== job.userMessageId)
        .slice(-this.config.context.max_history_messages);

      // Which user messages may re-send their attachments: the last N user turns.
      const imageTurns = new Set<string>();
      let turns = 0;
      for (let i = history.length - 1; i >= 0; i--) {
        const message = history[i];
        if (message === undefined || message.role !== "user") continue;
        turns += 1;
        if (turns > this.config.context.attachment_turns) break;
        imageTurns.add(message.id);
      }

      // Which assistant messages may re-send their generated images: the last N image turns.
      const generatedTurns = new Set<string>();
      if (vision && this.config.context.include_generated_images) {
        let imageMessages = 0;
        for (let i = history.length - 1; i >= 0; i--) {
          const message = history[i];
          if (message === undefined || message.role !== "assistant" || message.images === undefined || message.images.length === 0) continue;
          imageMessages += 1;
          if (imageMessages > this.config.context.generated_image_turns) break;
          generatedTurns.add(message.id);
        }
      }

      for (const message of history) {
        if (message.role === "assistant") {
          if (message.text.trim().length === 0 && message.images === undefined) continue;
          const text = message.text.trim().length > 0 ? message.text : "(generated an image in response to the user)";
          const imageParts =
            generatedTurns.has(message.id) && message.images !== undefined && message.images.length > 0
              ? await this.generatedImageParts(message.images)
              : [];
          messages.push({ role: "assistant", content: text });
          // The backend only accepts image content on user/tool messages, so a replayed
          // generated image rides in a synthetic user message right after the assistant turn.
          if (imageParts.length > 0) {
            messages.push({
              role: "user",
              content: [{ type: "text", text: "(image the assistant generated in response to the user)" }, ...imageParts],
            });
          }
          continue;
        }
        if (vision && message.attachments.length > 0 && imageTurns.has(message.id)) {
          const parts: ContentPart[] = [];
          if (message.text.trim().length > 0) parts.push({ type: "text", text: message.text });
          for (const part of await this.attachmentParts(message.attachments)) parts.push(part);
          messages.push({ role: "user", content: parts });
        } else {
          let text = message.text;
          if (!vision && message.attachments.length > 0) {
            text += `\n[The user attached ${message.attachments.length} image(s) to this message, but the current model cannot see images.]`;
          }
          messages.push({ role: "user", content: text });
        }
      }
    }

    const attachments = job.attachments ?? [];
    const parts: ContentPart[] = [];
    if (job.prompt.trim().length > 0) parts.push({ type: "text", text: job.prompt });
    if (attachments.length > 0 && vision) {
      for (const part of await this.attachmentParts(attachments)) parts.push(part);
    } else if (attachments.length > 0) {
      parts.push({ type: "text", text: `[The user attached ${attachments.length} image(s), but the current model cannot see images.]` });
    }
    if (parts.length === 0) parts.push({ type: "text", text: "(The user sent only image attachments.)" });
    // A single text part goes as a plain string - the most compatible shape for any backend.
    messages.push({ role: "user", content: parts.length === 1 && parts[0]?.type === "text" ? parts[0].text : parts });

    return this.compactToBudget(messages);
  }

  /** Rough token estimate: ~4 characters per text token plus a flat cost per image. */
  private estimateTokens(messages: ChatMessage[]): number {
    let tokens = 0;
    for (const message of messages) {
      if (typeof message.content === "string") {
        tokens += Math.ceil(message.content.length / 4);
        continue;
      }
      for (const part of message.content) {
        tokens += part.type === "text" ? Math.ceil(part.text.length / 4) : IMAGE_TOKEN_COST;
      }
    }
    return tokens;
  }

  /**
   * Compaction pass: when the prompt exceeds the token budget, drop oldest history
   * messages first (the system prompt and the current user message always stay), then
   * shed image parts from the oldest message that still has one. The current message
   * keeps its attachments - shedding those would recreate the "I don't see any images"
   * failure this feature exists to fix.
   *
   * Plugin tool exchanges are dropped as a pair: an orphaned call or result is rejected
   * by OpenAI-compatible backends. They only ever sit at the end of the conversation,
   * so they go from there and never from history.
   */
  private compactToBudget(messages: ChatMessage[]): ChatMessage[] {
    const budget = this.config.context.max_context_tokens;
    if (budget <= 0) return messages;

    // Never drop the system prompt or the final user message.
    const result = messages.slice(0, 1).concat(messages.slice(1, -1));
    const current = messages[messages.length - 1];
    while (this.estimateTokens([...result, ...(current === undefined ? [] : [current])]) > budget && result.length > 1) {
      if (!this.dropTrailingToolExchange(result)) result.splice(1, 1);
    }

    // Still over: shed image parts oldest-first; text-only history is cheap to keep.
    if (current !== undefined && this.estimateTokens([...result, current]) > budget) {
      for (let i = 0; i < result.length; i++) {
        const message = result[i];
        if (message === undefined || typeof message.content === "string") continue;
        const hasImage = message.content.some((part) => part.type === "image_url");
        if (!hasImage) continue;
        const textOnly = message.content.filter((part) => part.type === "text");
        result[i] = {
          role: message.role,
          content: textOnly.length > 0 ? textOnly : [{ type: "text", text: "(an image was attached here but was dropped to fit the context budget)" }],
        };
      }
    }

    result.push(...(current === undefined ? [] : [current]));
    return result;
  }

  /** Remove one trailing assistant-tool-call + tool-result pair. False when none is present. */
  private dropTrailingToolExchange(messages: ChatMessage[]): boolean {
    const last = messages[messages.length - 1];
    if (last === undefined || last.role !== "tool") return false;
    const before = messages[messages.length - 2];
    if (before === undefined || before.role !== "assistant" || before.tool_calls === undefined) return false;
    messages.pop();
    messages.pop();
    return true;
  }

  /** Most recent assistant message with generated images in a conversation, if any. */
  private lastGeneratedImages(conversationId: string): Array<{ file: string; url: string }> | null {
    const history = this.conversations.listMessages(conversationId);
    for (let i = history.length - 1; i >= 0; i--) {
      const message = history[i];
      if (message !== undefined && message.role === "assistant" && message.images !== undefined && message.images.length > 0) {
        return message.images;
      }
    }
    return null;
  }

  /** Attachments as OpenAI vision parts (base64 data URLs); unreadable ones are skipped. */
  private async attachmentParts(attachments: Attachment[]): Promise<ContentPart[]> {
    const parts: ContentPart[] = [];
    for (const attachment of attachments) {
      const upload = this.conversations.getUpload(attachment.id);
      if (upload === undefined || !this.conversations.uploadExists(upload)) continue;
      try {
        const data = this.conversations.readUpload(upload);
        parts.push({ type: "image_url", image_url: { url: `data:${upload.mime};base64,${data.toString("base64")}` } });
      } catch {
        // An unreadable file must not sink the whole job.
      }
    }
    return parts;
  }

  /** Generated images (job artifacts) as OpenAI vision parts; missing files are skipped. */
  private generatedImageParts(images: Array<{ file: string; url: string }>): Promise<ContentPart[]> {
    const parts: ContentPart[] = [];
    for (const image of images) {
      // The artifact ref is "<jobId>/<filename>" inside results_dir - keep it contained.
      const safePath = path.resolve(this.rootDir, this.config.results_dir, image.file);
      const root = path.resolve(this.rootDir, this.config.results_dir);
      if (!safePath.startsWith(root + path.sep) || !existsSync(safePath)) continue;
      try {
        const data = readFileSync(safePath);
        const ext = path.extname(safePath).toLowerCase();
        const mime = GENERATED_MIMES[ext] ?? "image/png";
        parts.push({ type: "image_url", image_url: { url: `data:${mime};base64,${data.toString("base64")}` } });
      } catch {
        // An unreadable artifact must not sink the whole job.
      }
    }
    return Promise.resolve(parts);
  }

  /** Generated images as raw bytes for image2image workflows (uploaded to ComfyUI). */
  private readGeneratedImages(images: Array<{ file: string; url: string }>): Array<{ name: string; data: Buffer; mime: string }> {
    const result: Array<{ name: string; data: Buffer; mime: string }> = [];
    for (const image of images) {
      const safePath = path.resolve(this.rootDir, this.config.results_dir, image.file);
      const root = path.resolve(this.rootDir, this.config.results_dir);
      if (!safePath.startsWith(root + path.sep) || !existsSync(safePath)) continue;
      try {
        const ext = path.extname(safePath).toLowerCase();
        result.push({ name: path.basename(safePath), data: readFileSync(safePath), mime: GENERATED_MIMES[ext] ?? "image/png" });
      } catch {
        // Skip unreadable artifacts.
      }
    }
    return result;
  }

  /** Attachments as raw bytes for image2image workflows (uploaded to ComfyUI). */
  private readAttachmentImages(attachments: Attachment[]): Array<{ name: string; data: Buffer; mime: string }> {
    const images: Array<{ name: string; data: Buffer; mime: string }> = [];
    for (const attachment of attachments) {
      const upload = this.conversations.getUpload(attachment.id);
      if (upload === undefined || !this.conversations.uploadExists(upload)) continue;
      try {
        images.push({ name: upload.name, data: this.conversations.readUpload(upload), mime: upload.mime });
      } catch {
        // Skip unreadable files.
      }
    }
    return images;
  }

  /** Idle timer: after N quiet seconds with no jobs, release the card completely. */
  startIdleTimer(onRelease: () => void): NodeJS.Timeout {
    const idleMs = this.config.comfyui.idle_unload_seconds * 1000;
    if (idleMs <= 0) return setInterval(() => {}, 3600_000); // disabled
    let lastActivity = Date.now();
    const timer = setInterval(() => {
      if (this.active !== null || this.queue.length > 0) {
        lastActivity = Date.now();
        return;
      }
      if (Date.now() - lastActivity >= idleMs && this.arbiter.currentOwner !== "none") {
        lastActivity = Date.now();
        onRelease();
      }
    }, Math.min(idleMs, 30_000));
    timer.unref();
    return timer;
  }
}