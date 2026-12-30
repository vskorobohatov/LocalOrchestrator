import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export class ConfigError extends Error {}

/** Minimal .env reader: KEY=VALUE lines, # comments, optional surrounding quotes.
 *  Values here WIN over anything inherited: the orchestrator is started by RemoteControl,
 *  whose scopes inherit RC's whole process environment (including stale secrets like an
 *  old STRATA_API_KEY from RC's own .env). The project .env is the source of truth. */
export function loadDotEnv(filePath: string): void {
  if (!existsSync(filePath)) return;
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

export function expandEnvRefs(value: string, source: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const resolved = process.env[name];
    if (resolved === undefined || resolved.length === 0) {
      throw new ConfigError(`${source}: environment variable ${name} is not set`);
    }
    return resolved;
  });
}

const serverSchema = z.object({
  host: z.string().min(1).default("127.0.0.1"),
  port: z.number().int().min(1).max(65535).default(8094),
});

const rcSchema = z.object({
  url: z.string().min(1).default("http://127.0.0.1:8091"),
  token: z.string().min(1),
  /** How long to wait for RC's start endpoint to report a service ready. */
  start_timeout_seconds: z.number().int().min(10).max(3600).default(900),
});

const strataSchema = z.object({
  url: z.string().min(1).default("http://127.0.0.1:8092"),
  api_key: z.string().min(1),
  /** RC service id that runs strata; the only LLM service the arbiter may control. */
  service_id: z.string().min(1).default("strata-v2"),
  /** Field key of the model selector on the RC card, and the profile values it accepts. */
  model_field: z.string().min(1).default("model"),
  default_model: z.string().min(1),
  /** Capable fallback profile: text jobs re-run here when the default model escalates. */
  escalation_model: z.string().min(1),
  /** The default model accepts image attachments (vision). Inkling profiles do; set false for text-only models. */
  default_model_vision: z.boolean().default(true),
  request_timeout_seconds: z.number().int().min(10).max(3600).default(600),
});

const comfyuiSchema = z.object({
  url: z.string().min(1).default("http://127.0.0.1:8093"),
  service_id: z.string().min(1).default("comfyui"),
  /** Unload ComfyUI's models right after a job instead of waiting for the idle timer. */
  free_after_job: z.boolean().default(true),
  idle_unload_seconds: z.number().int().min(0).max(86400).default(600),
});

const vramSchema = z.object({
  /** DRM card whose mem_info_vram_used the arbiter polls; empty auto-detects the largest. */
  card_path: z.string().default(""),
  /** Bytes of VRAM considered "free enough" to start the next tenant. */
  free_threshold_bytes: z.number().int().min(0).default(2 * 1024 * 1024 * 1024),
  evict_timeout_seconds: z.number().int().min(10).max(600).default(180),
  poll_interval_ms: z.number().int().min(250).max(10000).default(1000),
  /** Consecutive sub-threshold readings required before the card counts as idle. Guards
   *  against starting a tenant during an evicted engine's VRAM dip mid-reload. */
  settle_reads: z.number().int().min(1).max(60).default(5),
  /** Budget for confirming a freshly started tenant answers its own health endpoint. */
  start_probe_seconds: z.number().int().min(5).max(600).default(120),
});

const routerSchema = z.object({
  /** Directory of markdown instruction files describing every service to the model. */
  instructions_dir: z.string().min(1).default("instructions"),
});

const contextSchema = z.object({
  /** How many past conversation messages are sent to the model with each job. */
  max_history_messages: z.number().int().min(0).max(200).default(20),
  /** How many of the most recent user turns re-send their attachments as vision input. */
  attachment_turns: z.number().int().min(1).max(10).default(2),
  /** Assistant-generated images are also sent back to the model (vision) so the user can
   *  ask for edits of previously generated pictures. Older ones stay text-only. */
  include_generated_images: z.boolean().default(true),
  /** How many recent assistant image turns are re-sent as vision input. */
  generated_image_turns: z.number().int().min(1).max(10).default(2),
  /** Rough token budget for the whole prompt (text + images). When exceeded, oldest
   *  history is dropped first and image parts are then shed until it fits. 0 disables. */
  max_context_tokens: z.number().int().min(0).max(1_000_000).default(24_000),
});

const uploadsSchema = z.object({
  /** Per-file size cap for image attachments. */
  max_bytes: z.number().int().min(1024).max(50 * 1024 * 1024).default(10 * 1024 * 1024),
  /** Attachments per message. */
  max_attachments: z.number().int().min(1).max(16).default(4),
});

const authSchema = z.object({
  /** Let users create their own accounts. The FIRST account is always creatable -
   *  a fresh install must be able to bootstrap even with registration closed. */
  allow_registration: z.boolean().default(true),
  min_password_length: z.number().int().min(6).max(128).default(10),
  /** Session lifetime in days; rolls forward automatically while a session is used. */
  session_days: z.number().int().min(1).max(365).default(90),
});

export const configSchema = z.object({
  server: serverSchema.prefault({}),
  auth_token: z.string().min(16, "auth_token must be at least 16 characters"),
  rc: rcSchema,
  strata: strataSchema,
  comfyui: comfyuiSchema.prefault({}),
  vram: vramSchema.prefault({}),
  router: routerSchema.prefault({}),
  context: contextSchema.prefault({}),
  uploads: uploadsSchema.prefault({}),
  auth: authSchema.prefault({}),
  /** Service ids the arbiter may start and stop. steam-vd must never appear here. */
  managed_services: z.array(z.string().min(1)).min(1).prefault(["strata-v2", "comfyui"]),
  results_dir: z.string().min(1).prefault("data/results"),
});

export type OrchestratorConfig = z.infer<typeof configSchema>;

/**
 * Model capability ranking: returns -1 if a is less capable than b, 0 if equal, 1 if a is more capable.
 * Models are ranked by their position in the config: default_model < escalation_model.
 */
export function compareModelCapability(config: OrchestratorConfig, a: string, b: string): number {
  const ranking = [config.strata.default_model, config.strata.escalation_model];
  const indexA = ranking.findIndex((m) => m === a || m.startsWith(a) || a.startsWith(m));
  const indexB = ranking.findIndex((m) => m === b || m.startsWith(b) || b.startsWith(m));
  
  if (indexA === -1 && indexB === -1) return 0;
  if (indexA === -1) return -1;
  if (indexB === -1) return 1;
  if (indexA < indexB) return -1;
  if (indexA > indexB) return 1;
  return 0;
}

export function loadConfig(rootDir: string): OrchestratorConfig {
  const filePath = path.join(rootDir, "config", "config.yaml");
  if (!existsSync(filePath)) {
    throw new ConfigError(`config file not found: ${filePath} (copy config/config.yaml.example)`);
  }
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new ConfigError(`failed to parse ${filePath}: ${String(error)}`);
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(`${filePath}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  const config = parsed.data;
  // Secrets may be written as ${NAME} in the YAML; resolve them against the environment.
  // The strata key normally arrives injected by RemoteControl at scope start (the card's
  // api_key secret field -> STRATA_API_KEY), so a missing value here means the keystore
  // entry was never set or was cleared - fail fast with a clear message instead of
  // letting every job die with a mysterious 401 later.
  try {
    config.auth_token = expandEnvRefs(config.auth_token, "config.yaml auth_token");
    config.rc.token = expandEnvRefs(config.rc.token, "config.yaml rc.token");
    config.strata.api_key = expandEnvRefs(config.strata.api_key, "config.yaml strata.api_key");
  } catch (error) {
    if (error instanceof ConfigError && error.message.includes("strata.api_key")) {
      throw new ConfigError(
        `${error.message}. Set it in RemoteControl: orchestrator card -> "Strata API key" field ` +
          `(stored in the RC keystore, injected as STRATA_API_KEY at start), then restart this service.`,
      );
    }
    throw error;
  }
  return config;
}