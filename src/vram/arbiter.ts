import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import type { OrchestratorConfig } from "../config.js";
import { compareModelCapability } from "../config.js";
import type { RcClient } from "../rc/client.js";

export type VramOwner = "none" | "strata" | "comfyui";

const DRM_DIR = "/sys/class/drm";

/** Pick the DRM card with the largest total VRAM (the XTX, not the Ryzen iGPU). */
function detectCardPath(configured: string): string | null {
  if (configured.length > 0) return configured;
  if (!existsSync(DRM_DIR)) return null;
  let best: { card: string; total: number } | null = null;
  for (const entry of readdirSync(DRM_DIR)) {
    const totalFile = path.join(DRM_DIR, entry, "device", "mem_info_vram_total");
    if (!existsSync(totalFile)) continue;
    const total = Number(readFileSync(totalFile, "utf8").trim());
    if (Number.isFinite(total) && (best === null || total > best.total)) best = { card: entry, total };
  }
  return best?.card ?? null;
}

export function readVramUsedBytes(cardPath: string | null): number | null {
  if (cardPath === null) return null;
  const file = path.join(DRM_DIR, cardPath, "device", "mem_info_vram_used");
  try {
    const value = Number(readFileSync(file, "utf8").trim());
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Exclusive VRAM ownership between strata and comfyui. One heavy tenant at a time:
 * acquiring for tool X evicts whoever holds the card, waits for the memory to actually
 * come back, then starts X through RemoteControl and waits for its health gate.
 * steam-vd is out of scope by construction - only configured service ids are addressable.
 */
export class VramArbiter {
  private owner: VramOwner = "none";
  private readonly cardPath: string | null;
  private operation: Promise<void> | null = null;

  constructor(
    private readonly config: OrchestratorConfig,
    private readonly rc: RcClient,
  ) {
    this.cardPath = detectCardPath(config.vram.card_path);
  }

  get currentOwner(): VramOwner {
    return this.owner;
  }

  get vramUsedBytes(): number | null {
    return readVramUsedBytes(this.cardPath);
  }

  private serviceIdFor(owner: VramOwner): string | null {
    if (owner === "strata") return this.config.strata.service_id;
    if (owner === "comfyui") return this.config.comfyui.service_id;
    return null;
  }

  /** Serialize acquisitions so two jobs can never fight over the card. */
  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.operation;
    let release: () => void = () => {};
    this.operation = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (previous !== null) await previous;
    try {
      return await fn();
    } finally {
      release();
      this.operation = null;
    }
  }

  /** Re-read RC's view of the world so a manually started model is respected. */
  async reconcile(): Promise<void> {
    const services = await this.rc.listServices();
    const strata = services.find((s) => s.id === this.config.strata.service_id);
    const comfy = services.find((s) => s.id === this.config.comfyui.service_id);
    const isUp = (s?: { status: string }) => s !== undefined && ["running", "ready", "external"].includes(s.status);
    if (isUp(strata) && isUp(comfy)) {
      // Both up means someone started them by hand; keep whichever holds VRAM.
      const used = this.vramUsedBytes;
      this.owner = used !== null && used > this.config.vram.free_threshold_bytes ? "strata" : "none";
    } else if (isUp(strata)) {
      this.owner = "strata";
    } else if (isUp(comfy)) {
      this.owner = "comfyui";
    } else {
      this.owner = "none";
    }
  }

  /**
   * Wait until the card is genuinely idle before handing it to the next tenant.
   *
   * A single reading below the threshold is not enough: an evicted engine frees its
   * weights, then a moment later starts loading the next model (strata reloads ~32 GiB
   * of experts and fills a 14 GiB expert cache), so VRAM dips and climbs back. Starting
   * the new tenant on that dip leaves it competing for memory mid-load - which is what
   * segfaulted ComfyUI's text encoder. The reading must therefore stay under the
   * threshold for `settle_reads` consecutive polls.
   */
  private async waitForVramFreed(): Promise<void> {
    const deadline = Date.now() + this.config.vram.evict_timeout_seconds * 1000;
    let stableReads = 0;
    for (;;) {
      const used = this.vramUsedBytes;
      if (used === null) return; // Unreadable card: nothing to gate on, proceed.
      if (used <= this.config.vram.free_threshold_bytes) {
        stableReads += 1;
        if (stableReads >= this.config.vram.settle_reads) return;
      } else {
        // Memory came back: the previous tenant is still working. Reset and keep waiting.
        stableReads = 0;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `VRAM not freed in time (still ${Math.round(used / 1024 / 1024)} MiB used, threshold ${Math.round(this.config.vram.free_threshold_bytes / 1024 / 1024)} MiB)`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, this.config.vram.poll_interval_ms));
    }
  }

  /**
   * Confirm an evicted service is really down. RC can report `stopped` while the engine
   * process it spawned is still tearing down (strata runs its GPU engine as a child of
   * the control process), so this also waits for VRAM to fall back to idle.
   */
  private async confirmEvicted(id: string): Promise<void> {
    const deadline = Date.now() + this.config.vram.evict_timeout_seconds * 1000;
    for (;;) {
      let status: string | null = null;
      try {
        status = (await this.rc.getService(id)).status;
      } catch {
        status = null; // RC unreachable mid-restart: fall through to the VRAM check.
      }
      const down = status === null || status === "stopped" || status === "failed";
      if (down) {
        const used = this.vramUsedBytes;
        // The engine may still be releasing memory after RC dropped the service.
        if (used === null || used <= this.config.vram.free_threshold_bytes) return;
      }
      if (Date.now() > deadline) {
        throw new Error(`service ${id} did not release the GPU in time (status ${status ?? "unknown"})`);
      }
      await new Promise((resolve) => setTimeout(resolve, this.config.vram.poll_interval_ms));
    }
  }

  /**
   * The model strata actually has loaded, per its unauthenticated /health endpoint - the
   * source of truth even when the service was started by hand. Null when strata is not answering.
   */
  private async loadedStrataModel(): Promise<string | null> {
    try {
      const response = await fetch(`${this.config.strata.url}/health`, { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) return null;
      const data = (await response.json()) as { model?: string };
      return typeof data.model === "string" && data.model.length > 0 ? data.model : null;
    } catch {
      return null;
    }
  }

  /**
   * Make sure `wanted` owns the card with the `model` profile when one is given.
   * Evicts the current holder first when needed - including a strata instance that is
   * up but running a different profile, which gets swapped (unload -> VRAM wait -> reload).
   * `model` selects the strata profile through the RC card's field when starting strata.
   */
  async acquire(wanted: "strata" | "comfyui", model?: string): Promise<void> {
    await this.reconcile();
    if (this.owner === wanted) {
      if (wanted === "strata" && model !== undefined) {
        const loaded = await this.loadedStrataModel();
        // Strata reports bare model names ("inkling-2-mini-sq-20") while RC option values
        // carry profile suffixes ("inkling-2-mini-sq-20-128k") - match on prefix either way.
        // An unverifiable probe keeps the current instance: a wrong-model job is cheaper
        // than a needless multi-minute restart.
        if (loaded === null || loaded === model || model.startsWith(loaded) || loaded.startsWith(model)) return;
        
        // Check if the loaded model is MORE capable than the requested one - if so, keep it.
        const capability = compareModelCapability(this.config, loaded, model);
        if (capability > 0) return;
        
        // Wrong profile on the card: swap it for the requested one.
        await this.rc.stopService(this.config.strata.service_id);
        this.owner = "none";
        await this.confirmEvicted(this.config.strata.service_id);
        await this.waitForVramFreed();
      } else {
        return;
      }
    }

    const evictId = this.serviceIdFor(this.owner);
    if (evictId !== null) {
      await this.rc.stopService(evictId);
      this.owner = "none";
      await this.confirmEvicted(evictId);
      await this.waitForVramFreed();
    }

    await this.startWithProbe(wanted, model);
    this.owner = wanted;
  }

  /**
   * Start a tenant and verify it actually came up healthy, retrying once.
   *
   * RC's health gate can pass on a service that is about to die - ComfyUI answered its
   * probe, then segfaulted loading the text encoder into a card strata was still filling.
   * A post-start probe catches that: if the process is gone we evict and retry once
   * rather than failing the job on a dead socket.
   */
  private async startWithProbe(wanted: "strata" | "comfyui", model?: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      if (wanted === "strata") {
        await this.rc.startService(
          this.config.strata.service_id,
          { [this.config.strata.model_field]: model ?? this.config.strata.default_model },
        );
      } else {
        await this.rc.startService(this.config.comfyui.service_id);
      }

      const healthy = await this.probeHealthy(wanted);
      if (healthy) return;

      // Not answering: tear it down and retry once on a freshly cleared card.
      const id = this.serviceIdFor(wanted);
      if (attempt >= 1 || id === null) {
        throw new Error(`${wanted} started but is not answering - check its log for a crash`);
      }
      try {
        await this.rc.stopService(id);
      } catch {
        // Already gone.
      }
      this.owner = "none";
      await this.waitForVramFreed();
    }
  }

  /** Poll the tenant's own health endpoint until it answers or the budget runs out. */
  private async probeHealthy(wanted: "strata" | "comfyui"): Promise<boolean> {
    const url = wanted === "strata" ? `${this.config.strata.url}/health` : `${this.config.comfyui.url}/system_stats`;
    const deadline = Date.now() + this.config.vram.start_probe_seconds * 1000;
    for (;;) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
        if (response.ok) return true;
      } catch {
        // Not up yet - or already dead. Keep polling until the budget expires.
      }
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, this.config.vram.poll_interval_ms));
    }
  }

  /** Release the card completely (the GUI's "Release VRAM" button, pre-gaming). */
  async release(): Promise<void> {
    await this.reconcile();
    for (const owner of ["strata", "comfyui"] as const) {
      const id = this.serviceIdFor(owner);
      if (id === null) continue;
      try {
        await this.rc.stopService(id);
      } catch {
        // Already stopped or unreachable - releasing is best effort.
      }
    }
    this.owner = "none";
  }

  /** ComfyUI-only model unload; keeps the service up for the next image job. */
  async freeComfyModels(): Promise<void> {
    try {
      await fetch(`${this.config.comfyui.url}/free`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unload_models: true, free_memory: true }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // ComfyUI not answering - the idle timer will stop the scope anyway.
    }
  }
}