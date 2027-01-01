import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export class ConfigError extends Error {}

/** Load .env file, overriding inherited environment variables. */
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

/** Like expandEnvRefs, but an unset variable resolves to an empty string instead of failing. */
export function expandOptionalEnvRefs(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => process.env[name] ?? "");
}

const serverSchema = z.object({
  host: z.string().min(1).default("127.0.0.1"),
  port: z.number().int().min(1).max(65535).default(8094),
});

const rcSchema = z.object({
  url: z.string().min(1).default("http://127.0.0.1:8091"),
  token: z.string().min(1),
  start_timeout_seconds: z.number().int().min(10).max(3600).default(900),
});

const strataSchema = z.object({
  url: z.string().min(1).default("http://127.0.0.1:8092"),
  api_key: z.string().min(1),
  service_id: z.string().min(1).default("strata-v2"),
  model_field: z.string().min(1).default("model"),
  default_model: z.string().min(1),
  escalation_model: z.string().min(1),
  default_model_vision: z.boolean().default(true),
  request_timeout_seconds: z.number().int().min(10).max(3600).default(600),
});

const comfyuiSchema = z.object({
  url: z.string().min(1).default("http://127.0.0.1:8093"),
  service_id: z.string().min(1).default("comfyui"),
  free_after_job: z.boolean().default(true),
  idle_unload_seconds: z.number().int().min(0).max(86400).default(600),
});

const vramSchema = z.object({
  card_path: z.string().default(""),
  free_threshold_bytes: z.number().int().min(0).default(2 * 1024 * 1024 * 1024),
  evict_timeout_seconds: z.number().int().min(10).max(600).default(180),
  poll_interval_ms: z.number().int().min(250).max(10000).default(1000),
  settle_reads: z.number().int().min(1).max(60).default(5),
  start_probe_seconds: z.number().int().min(5).max(600).default(120),
});

const routerSchema = z.object({
  instructions_dir: z.string().min(1).default("instructions"),
});

const firecrawlSchema = z.object({
  api_key: z.string().default(""),
  api_url: z.string().min(1).default("https://api.firecrawl.dev/v2"),
  timeout_seconds: z.number().int().min(5).max(300).default(60),
  max_results: z.number().int().min(1).max(10).default(5),
  max_page_chars: z.number().int().min(1000).max(200_000).default(12_000),
});

const pluginsSchema = z.object({
  firecrawl: firecrawlSchema.prefault({}),
});

const contextSchema = z.object({
  max_history_messages: z.number().int().min(0).max(200).default(20),
  attachment_turns: z.number().int().min(1).max(10).default(2),
  include_generated_images: z.boolean().default(true),
  generated_image_turns: z.number().int().min(1).max(10).default(2),
  max_context_tokens: z.number().int().min(0).max(1_000_000).default(24_000),
});

const uploadsSchema = z.object({
  max_bytes: z.number().int().min(1024).max(50 * 1024 * 1024).default(10 * 1024 * 1024),
  max_attachments: z.number().int().min(1).max(16).default(4),
});

const authSchema = z.object({
  allow_registration: z.boolean().default(true),
  min_password_length: z.number().int().min(6).max(128).default(10),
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
  plugins: pluginsSchema.prefault({}),
  context: contextSchema.prefault({}),
  uploads: uploadsSchema.prefault({}),
  auth: authSchema.prefault({}),
  managed_services: z.array(z.string().min(1)).min(1).prefault(["strata-v2", "comfyui"]),
  results_dir: z.string().min(1).prefault("data/results"),
});

export type OrchestratorConfig = z.infer<typeof configSchema>;

/** Compare model capability: returns -1 if a < b, 0 if equal, 1 if a > b. */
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
  // Resolve ${NAME} secrets from environment. Fail fast on missing strata key.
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
  config.plugins.firecrawl.api_key = expandOptionalEnvRefs(config.plugins.firecrawl.api_key);
  return config;
}