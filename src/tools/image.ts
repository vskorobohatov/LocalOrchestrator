import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { OrchestratorConfig } from "../config.js";

export interface WorkflowTemplate {
  name: string;
  description: string;
  /** ComfyUI API-format graph, used verbatim when no prompt slots are declared. */
  graph: Record<string, unknown>;
  /** Where the image prompt is injected: node id + field path inside that node. */
  promptSlots: Array<{ node: string; fields: string[] }>;
}

export interface ImageResult {
  images: Array<{ file: string; url: string }>;
}

/** Load workflow templates from workflows/<name>.json (+ optional <name>.yaml meta). */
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
    let promptSlots: WorkflowTemplate["promptSlots"] = [];
    const metaPath = path.join(workflowsDir, `${name}.yaml`);
    if (existsSync(metaPath)) {
      try {
        const meta = parseYaml(readFileSync(metaPath, "utf8")) as {
          description?: string;
          prompt_slots?: Array<{ node: string; fields: string[] }>;
        };
        if (typeof meta.description === "string") description = meta.description;
        if (Array.isArray(meta.prompt_slots)) promptSlots = meta.prompt_slots;
      } catch {
        // Meta is optional; the graph alone still works with no injection.
      }
    }
    templates.push({ name, description, graph, promptSlots });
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

/** Inject the prompt into every declared slot of a deep copy of the API-format graph. */
export function injectPrompt(template: WorkflowTemplate, prompt: string): Record<string, unknown> {
  const graph = structuredClone(template.graph);
  for (const slot of template.promptSlots) {
    const node = graph[slot.node] as Record<string, unknown> | undefined;
    if (node !== undefined) setByPath(node, slot.fields, prompt);
  }
  return graph;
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
): Promise<ImageResult> {
  const graph = injectPrompt(template, prompt);

  const queueResponse = await fetch(`${config.comfyui.url}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: graph, client_id: `orchestrator-${jobId}` }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!queueResponse.ok) {
    const body = await queueResponse.text().catch(() => "");
    throw new Error(`ComfyUI rejected the prompt (${queueResponse.status}): ${body.slice(0, 400)}`);
  }
  const queued = (await queueResponse.json()) as { prompt_id?: string };
  const promptId = queued.prompt_id;
  if (promptId === undefined) throw new Error("ComfyUI did not return a prompt_id");

  // Poll history until the job completes or fails. Image generation can take minutes.
  const deadline = Date.now() + config.strata.request_timeout_seconds * 1000;
  let entry: ComfyHistoryEntry | undefined;
  for (;;) {
    const historyResponse = await fetch(`${config.comfyui.url}/history/${encodeURIComponent(promptId)}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (historyResponse.ok) {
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

  const images = entry?.outputs ? Object.values(entry.outputs).flatMap((output) => output.images ?? []) : [];
  if (images.length === 0) throw new Error("ComfyUI finished but produced no images");

  const resultsDir = path.join(rootDir, config.results_dir, jobId);
  mkdirSync(resultsDir, { recursive: true });
  const saved: ImageResult["images"] = [];
  for (const [index, image] of images.entries()) {
    const filename = image.filename;
    if (filename === undefined) continue;
    // Fetch through ComfyUI's /view - it resolves the configured output directories.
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
      // Relative URL: the GUI resolves it against its own page, which keeps it
      // inside the nginx /apps/orchestrator/ prefix when reached through the tunnel.
      url: `api/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(targetName)}`,
    });
  }
  if (saved.length === 0) throw new Error("could not download any generated image from ComfyUI");
  return { images: saved };
}