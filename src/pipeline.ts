import path from "node:path";
import type { OrchestratorConfig } from "./config.js";
import type { JobStore } from "./store/jobs.js";
import type { VramArbiter } from "./vram/arbiter.js";
import { route, type RoutingDecision } from "./router/index.js";
import { runTextJob, strataIsLoaded } from "./tools/llm.js";
import { loadWorkflows, findWorkflow, runImageJob, workflowNames, type WorkflowTemplate } from "./tools/image.js";

/**
 * The job pipeline: route -> acquire VRAM -> run tool -> collect result.
 * One job runs at a time (the arbiter serializes acquisitions and the GPU is one device),
 * but jobs are accepted immediately and queue up so the GUI can show position.
 */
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
  submit(prompt: string): { id: string } {
    const job = this.store.create(prompt);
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
      return true;
    }
    if (this.active === id && ["routing", "acquiring", "running"].includes(job.state)) {
      // The running step checks the store between phases; marking it cancelled here
      // makes it stop at the next checkpoint. ComfyUI-side interrupt is phase 4.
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
          this.store.update(id, { state: "failed", phase: "failed", error: error instanceof Error ? error.message : String(error), finishedAt: Date.now() });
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
    this.store.update(id, { state: "routing", phase: "understanding the request", startedAt: Date.now() });

    const loaded = await strataIsLoaded(this.config);
    const decision: RoutingDecision = await route(job.prompt, {
      config: this.config,
      strataLoaded: loaded,
      workflows: this.workflowList,
    });
    if (this.isCancelled(id)) return;
    this.store.update(id, { tool: decision.tool, workflow: decision.workflow, phase: `routing: ${decision.reason}` });

    this.store.update(id, { state: "acquiring", phase: decision.tool === "image" ? "preparing ComfyUI (may take minutes on first start)" : "preparing the language model (may take minutes on first start)" });
    await this.arbiter.runExclusive(async () => {
      if (this.isCancelled(id)) return;
      await this.arbiter.acquire(
        decision.tool === "image" ? "comfyui" : "strata",
        decision.tool === "image" ? undefined : this.config.strata.default_model,
      );
      if (this.isCancelled(id)) return;

      this.store.update(id, { state: "running", phase: decision.tool === "image" ? "generating the image" : "thinking" });
      if (decision.tool === "image") {
        const template = findWorkflow(this.workflows, decision.workflow);
        if (template === null) {
          throw new Error(`no image workflow is registered${this.workflowList.length === 0 ? " - drop an API-format JSON into workflows/ and restart" : ""}`);
        }
        const result = await runImageJob(this.config, template, decision.prompt, id, this.rootDir);
        if (this.config.comfyui.free_after_job) await this.arbiter.freeComfyModels();
        this.store.update(id, { state: "done", phase: "done", resultImages: result.images, finishedAt: Date.now() });
      } else {
        // First pass on the default (decision) model, with the escalate tool offered.
        let result = await runTextJob(this.config, decision.prompt, { allowEscalation: true });
        if (result.escalated === true) {
          // Exactly one escalation per job: swap the card to the capable profile and re-run.
          this.store.update(id, { phase: `escalating to ${this.config.strata.escalation_model}: ${result.escalateReason ?? "no reason given"}` });
          await this.arbiter.acquire("strata", this.config.strata.escalation_model);
          if (this.isCancelled(id)) return;
          this.store.update(id, { phase: "thinking on the escalated model" });
          result = await runTextJob(this.config, decision.prompt, { allowEscalation: false });
        }
        this.store.update(id, { state: "done", phase: "done", model: result.model, escalated: result.escalated === true, resultText: result.text ?? "", finishedAt: Date.now() });
      }
    });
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