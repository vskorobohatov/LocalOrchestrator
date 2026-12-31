import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { OrchestratorConfig } from "../config.js";

export interface WorkflowTemplate {
  name: string;
  description: string;
  instructionFile?: string;
  graph: Record<string, unknown>;
  promptSlots: Array<{ node: string; fields: string[] }>;
  acceptsInputImages: boolean;
  imageSlots: Array<{ node: string; fields: string[] }>;
}

export interface ImageResult {
  images: Array<{ file: string; url: string }>;
}

/** Load workflow templates from workflows directory. */
export function loadWorkflows(workflowsDir: string): WorkflowTemplate[] {
  if (!existsSync(workflowsDir)) return [];
  const templates: WorkflowTemplate[] = [];
  for (const entry of readdirSync(workflowsDir).sort()) {
    if (!entry.endsWith(".json")) continue;
    const name = entry.replace(/\.json$/, "");
    let graph: Record<string, unknown>;
    try {
      graph = JSON.parse(readFileSync(path.join(workflowsDir, entry), "utf8")) as Record<string, unknown>;
    } catch {
      continue; // Skip malformed templates rather than refusing to start.
    }
    let description = `Generate an image with the ${name} workflow.`;
    let instructionFile: string | undefined;
    let promptSlots: WorkflowTemplate["promptSlots"] = [];
    let acceptsInputImages = false;
    let imageSlots: WorkflowTemplate["imageSlots"] = [];
    const metaPath = path.join(workflowsDir, `${name}.yaml`);
    if (existsSync(metaPath)) {
      try {
        const meta = parseYaml(readFileSync(metaPath, "utf8")) as {
          description?: string;
          instructions?: string;
          prompt_slots?: Array<{ node: string; fields: string[] }>;
          accepts_input_images?: boolean;
          image_slots?: Array<{ node: string; fields: string[] }>;
        };
        if (typeof meta.description === "string") description = meta.description;
        if (typeof meta.instructions === "string" && meta.instructions.trim().length > 0) instructionFile = meta.instructions.trim();
        if (Array.isArray(meta.prompt_slots)) promptSlots = meta.prompt_slots;
        acceptsInputImages = meta.accepts_input_images === true;
        if (Array.isArray(meta.image_slots)) imageSlots = meta.image_slots;
      } catch {
      }
    }
    templates.push({
      name,
      description,
      ...(instructionFile === undefined ? {} : { instructionFile }),
      graph,
      promptSlots,
      acceptsInputImages,
      imageSlots,
    });
  }
  return templates;
}

function setByPath(target: Record<string, unknown>, fields: string[], value: unknown): void {
  let cursor = target;
  for (const field of fields.slice(0, -1)) {
    const next = cursor[field];
    if (typeof next !== "object" || next === null) return;
    cursor = next as Record<string, unknown>;
  }
  const last = fields[fields.length - 1];
  if (last !== undefined) cursor[last] = value;
}

/**
 * Inject the prompt into every declared slot, and (for image2image workflows) the
 * uploaded image names into the LoadImage slots, of a deep copy of the API-format graph.
 */
export function injectPrompt(template: WorkflowTemplate, prompt: string, imageRefs?: string[]): Record<string, unknown> {
  const graph = structuredClone(template.graph);
  for (const slot of template.promptSlots) {
    const node = graph[slot.node] as Record<string, unknown> | undefined;
    if (node !== undefined) setByPath(node, slot.fields, prompt);
  }
  if (imageRefs !== undefined && template.imageSlots.length > 0) {
    imageRefs.forEach((ref, index) => {
      const slot = template.imageSlots[index] ?? template.imageSlots[0];
      if (slot === undefined) return;
      const node = graph[slot.node] as Record<string, unknown> | undefined;
      if (node !== undefined) setByPath(node, slot.fields, ref);
    });
  }
  return graph;
}

/** Push an attachment into ComfyUI's input directory. */
export async function uploadImageToComfyUI(config: OrchestratorConfig, filename: string, data: Buffer, mime: string): Promise<string> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(data)], { type: mime }), filename);
  form.append("type", "input");
  form.append("overwrite", "true");
  const response = await fetchWithDiagnosis(
    config,
    `${config.comfyui.url}/upload/image`,
    () => ({
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(60_000),
    }),
    "uploading the image to ComfyUI",
  );
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`ComfyUI rejected the image upload (${response.status}): ${body.slice(0, 200)}`);
  }
  const result = (await response.json()) as { name?: string; subfolder?: string };
  if (typeof result.name !== "string" || result.name.length === 0) throw new Error("ComfyUI upload response did not include a name");
  return typeof result.subfolder === "string" && result.subfolder.length > 0 ? `${result.subfolder}/${result.name}` : result.name;
}

/**
 * Wrap a ComfyUI call so an unreachable backend says so. Node reports a refused or
 * dead connection as the bare string "fetch failed", which tells the reader nothing;
 * in practice it means ComfyUI is not listening (stopped, or crashed - it segfaults when
 * VRAM runs out mid-load). Naming the service and its log turns that into a lead.
 */
async function fetchWithDiagnosis(
  config: OrchestratorConfig,
  url: string,
  init: () => RequestInit,
  action: string,
): Promise<Response> {
  try {
    return await fetch(url, init());
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `could not reach ComfyUI at ${config.comfyui.url} while ${action} (${reason}). ` +
        `It is either stopped or crashed - check the comfyui service log.`,
    );
  }
}

/** Whether ComfyUI's HTTP endpoint still answers - tells a crash apart from a hiccup. */
async function comfyUIAnswers(config: OrchestratorConfig): Promise<boolean> {
  try {
    const response = await fetch(`${config.comfyui.url}/system_stats`, { signal: AbortSignal.timeout(5_000) });
    return response.ok;
  } catch {
    return false;
  }
}

export function workflowNames(templates: WorkflowTemplate[]): string[] {
  return templates.map((t) => t.name);
}

export function findWorkflow(templates: WorkflowTemplate[], name: string | undefined): WorkflowTemplate | null {
  if (name === undefined) return templates[0] ?? null;
  return templates.find((t) => t.name === name) ?? null;
}

interface ComfyHistoryEntry {
  status?: { status_str?: string; completed?: boolean };
  outputs?: Record<string, { images?: Array<{ filename?: string; subfolder?: string; type?: string }> }>;
}

export interface ImageJobOptions {
  /** User attachments (image2image): uploaded to ComfyUI and injected into the image slots. */
  inputImages?: Array<{ name: string; data: Buffer; mime: string }>;
  /** Aborts the wait loop when the job is cancelled. */
  signal?: AbortSignal;
  /** Live sampling progress (KSampler steps) from ComfyUI's WebSocket API, when available. */
  onProgress?: (progress: ImageProgress) => void;
}

export interface ImageProgress {
  value: number;
  max: number;
  node?: string;
}

/**
 * Live sampling progress via ComfyUI's WebSocket API. ComfyUI broadcasts every
 * event to every connected client, so messages are filtered by prompt_id. The
 * socket is strictly best-effort: any failure leaves the /history polling loop
 * (the source of truth for completion) untouched. Returns a close function.
 */
function trackProgress(
  comfyUrl: string,
  promptId: string,
  clientId: string,
  onProgress: ((progress: ImageProgress) => void) | undefined,
): () => void {
  if (onProgress === undefined) return () => {};
  let socket: WebSocket | null = null;
  try {
    const wsUrl = new URL('/ws', comfyUrl);
    wsUrl.protocol = comfyUrl.startsWith('https') ? 'wss:' : 'ws:';
    wsUrl.searchParams.set('clientId', clientId);
    socket = new WebSocket(wsUrl.toString());
    socket.onmessage = (event: MessageEvent) => {
      try {
        const message = JSON.parse(String(event.data)) as { type?: string; data?: Record<string, unknown> };
        if (message.type !== 'progress' || message.data === undefined) return;
        if (message.data['prompt_id'] !== promptId) return;
        const value = Number(message.data['value']);
        const max = Number(message.data['max']);
        if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return;
        const node = typeof message.data['node'] === 'string' ? message.data['node'] : undefined;
        onProgress({ value, max, ...(node === undefined ? {} : { node }) });
      } catch {
        // Malformed frame: ignore, polling still decides completion.
      }
    };
    socket.onerror = () => {
      // A dead socket must never affect the job; history polling carries on.
    };
  } catch {
    // Unparseable URL or unsupported environment: progress stays unavailable.
  }
  return () => {
    try {
      socket?.close();
    } catch {
    }
  };
}

/**
 * Queue a workflow on ComfyUI, wait for it through /history, then download the output
 * images into the orchestrator's results directory so the GUI can serve them.
 */
export async function runImageJob(
  config: OrchestratorConfig,
  template: WorkflowTemplate,
  prompt: string,
  jobId: string,
  rootDir: string,
  options: ImageJobOptions = {},
): Promise<ImageResult> {
  let imageRefs: string[] | undefined;
  if (options.inputImages !== undefined && options.inputImages.length > 0 && template.acceptsInputImages) {
    imageRefs = [];
    for (const image of options.inputImages) {
      imageRefs.push(await uploadImageToComfyUI(config, image.name, image.data, image.mime));
    }
  }
  const graph = injectPrompt(template, prompt, imageRefs);

  const queueResponse = await fetchWithDiagnosis(
    config,
    `${config.comfyui.url}/prompt`,
    () => ({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: graph, client_id: `orchestrator-${jobId}` }),
      signal: AbortSignal.timeout(30_000),
    }),
    "queueing the workflow",
  );
  if (!queueResponse.ok) {
    const body = await queueResponse.text().catch(() => "");
    throw new Error(`ComfyUI rejected the prompt (${queueResponse.status}): ${body.slice(0, 400)}`);
  }
  const queued = (await queueResponse.json()) as { prompt_id?: string };
  const promptId = queued.prompt_id;
  if (promptId === undefined) throw new Error("ComfyUI did not return a prompt_id");

  const closeProgress = trackProgress(config.comfyui.url, promptId, `orchestrator-${jobId}`, options.onProgress);
  try {
    const deadline = Date.now() + config.strata.request_timeout_seconds * 1000;
    let entry: ComfyHistoryEntry | undefined;
    // A single unreachable poll must not kill the job - ComfyUI can be briefly silent while
    // loading models. Only consecutive failures count; once they exhaust the allowance the
    // error distinguishes a live-but-muted ComfyUI from one that died mid-generation.
    let pollFailures = 0;
    for (;;) {
      if (options.signal?.aborted === true) throw new Error("image job aborted");
      let historyResponse: Response | undefined;
      try {
        historyResponse = await fetchWithDiagnosis(
          config,
          `${config.comfyui.url}/history/${encodeURIComponent(promptId)}`,
          () => ({ signal: AbortSignal.timeout(10_000) }),
          "polling the job status",
        );
        pollFailures = 0;
      } catch (error) {
        pollFailures += 1;
        if (pollFailures >= 3) {
          const reason = error instanceof Error ? error.message : String(error);
          const alive = await comfyUIAnswers(config);
          throw new Error(
            alive
              ? `ComfyUI stopped answering status polls after ${pollFailures} tries (${reason}) - it is up but not responding; check the comfyui service log.`
              : `ComfyUI died while the job was running (${reason}) - it crashed or was stopped mid-generation; check the comfyui service log and send the message again.`,
          );
        }
      }
      if (historyResponse !== undefined && historyResponse.ok) {
        const history = (await historyResponse.json()) as Record<string, ComfyHistoryEntry>;
        entry = history[promptId];
        if (entry !== undefined) {
          const state = entry.status?.status_str;
          if (state === "success" || entry.status?.completed === true) break;
          if (state === "error") throw new Error("ComfyUI reported an execution error - check its log for details");
        }
      }
      if (Date.now() > deadline) throw new Error("ComfyUI job timed out");
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    return await collectOutputs(config, entry, jobId, rootDir);
  } finally {
    closeProgress();
  }
}

async function collectOutputs(config: OrchestratorConfig, entry: ComfyHistoryEntry | undefined, jobId: string, rootDir: string): Promise<ImageResult> {
  const images = entry?.outputs ? Object.values(entry.outputs).flatMap((output) => output.images ?? []) : [];
  if (images.length === 0) throw new Error("ComfyUI finished but produced no images");

  const resultsDir = path.join(rootDir, config.results_dir, jobId);
  mkdirSync(resultsDir, { recursive: true });
  const saved: ImageResult["images"] = [];
  for (const [index, image] of images.entries()) {
    const filename = image.filename;
    if (filename === undefined) continue;
    const viewUrl = new URL("/view", config.comfyui.url);
    viewUrl.searchParams.set("filename", filename);
    const subfolder = image.subfolder ?? "";
    if (subfolder.length > 0) viewUrl.searchParams.set("subfolder", subfolder);
    viewUrl.searchParams.set("type", image.type ?? "output");
    const imageResponse = await fetch(viewUrl, { signal: AbortSignal.timeout(60_000) });
    if (!imageResponse.ok) continue;
    const ext = path.extname(filename) || ".png";
    const targetName = images.length === 1 ? `image${ext}` : `image-${index + 1}${ext}`;
    writeFileSync(path.join(resultsDir, targetName), Buffer.from(await imageResponse.arrayBuffer()));
    saved.push({
      file: `${jobId}/${targetName}`,
      url: `api/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(targetName)}`,
    });
  }
  if (saved.length === 0) throw new Error("could not download any generated image from ComfyUI");
  return { images: saved };
}