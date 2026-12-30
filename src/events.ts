import type { Job } from "./store/jobs.js";

/** Events streamed to GUI subscribers of a running job (SSE frames on /api/jobs/:id/stream). */
export type JobEvent =
  /** Full job snapshot - sent on stream connect so the client can sync state. */
  | { type: "state"; job: Job }
  /** An appended chunk of the streaming text answer. */
  | { type: "delta"; text: string }
  /** Full text accumulated so far - sent once on stream connect; clients REPLACE their text. */
  | { type: "snapshot"; text: string }
  /** An appended chunk of the model's reasoning/thinking (thinking-capable models only). */
  | { type: "reasoning_delta"; text: string }
  /** Full reasoning accumulated so far - sent once on stream connect; clients REPLACE. */
  | { type: "reasoning_snapshot"; text: string }
  /** Discard accumulated text and reasoning (the escalation re-run starts from scratch). */
  | { type: "reset" }
  /** ComfyUI sampling progress (KSampler steps). */
  | { type: "progress"; value: number; max: number; node?: string }
  | { type: "done"; job: Job }
  | { type: "cancelled" }
  | { type: "error"; message: string };

/**
 * Per-job publish/subscribe with a text accumulator, so a client that connects
 * mid-stream (or reconnects after a drop) receives everything written so far as
 * one snapshot delta before live events continue.
 */
export class JobEventBus {
  private readonly subscribers = new Map<string, Set<(event: JobEvent) => void>>();
  private readonly text = new Map<string, string>();
  private readonly reasoning = new Map<string, string>();

  publish(jobId: string, event: JobEvent): void {
    if (event.type === "delta") {
      this.text.set(jobId, (this.text.get(jobId) ?? "") + event.text);
    } else if (event.type === "reasoning_delta") {
      this.reasoning.set(jobId, (this.reasoning.get(jobId) ?? "") + event.text);
    } else if (event.type === "reset") {
      this.text.delete(jobId);
      this.reasoning.delete(jobId);
    } else if (event.type === "done" || event.type === "error" || event.type === "cancelled") {
      // Finished jobs keep their accumulators briefly for in-flight snapshots;
      // the authoritative final state lives in the job store.
      const timer = setTimeout(() => {
        this.text.delete(jobId);
        this.reasoning.delete(jobId);
      }, 60_000);
      timer.unref();
    }
    const set = this.subscribers.get(jobId);
    if (set === undefined) return;
    for (const fn of set) fn(event);
  }

  /** Subscribe and read the accumulators atomically (synchronous - no lost-delta race). */
  subscribeWithSnapshot(jobId: string, fn: (event: JobEvent) => void): { accumulated: string; reasoning: string; unsubscribe: () => void } {
    const accumulated = this.text.get(jobId) ?? "";
    const reasoning = this.reasoning.get(jobId) ?? "";
    let set = this.subscribers.get(jobId);
    if (set === undefined) {
      set = new Set();
      this.subscribers.set(jobId, set);
    }
    set.add(fn);
    return {
      accumulated,
      reasoning,
      unsubscribe: () => {
        set?.delete(fn);
        if (set !== undefined && set.size === 0) this.subscribers.delete(jobId);
      },
    };
  }
}