import type { OrchestratorConfig } from "../config.js";

export interface TextResult {
  text: string;
  model: string;
}

/** Chat completion against strata's OpenAI-compatible endpoint. Non-streaming in v1. */
export async function runTextJob(config: OrchestratorConfig, prompt: string): Promise<TextResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.strata.request_timeout_seconds * 1000);
  try {
    const modelsResponse = await fetch(`${config.strata.url}/v1/models`, {
      headers: { Authorization: `Bearer ${config.strata.api_key}` },
      signal: AbortSignal.timeout(5_000),
    }).catch(() => null);
    let model = "default";
    if (modelsResponse !== null && modelsResponse.ok) {
      const data = (await modelsResponse.json()) as { data?: Array<{ id?: string }> };
      model = data.data?.[0]?.id ?? model;
    }

    const response = await fetch(`${config.strata.url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.strata.api_key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "You are a helpful assistant on a home AI server. Answer concisely." },
          { role: "user", content: prompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`strata chat failed (${response.status}): ${body.slice(0, 300)}`);
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      model?: string;
    };
    const text = data.choices?.[0]?.message?.content;
    if (text === undefined || text.length === 0) throw new Error("strata returned an empty response");
    return { text, model: data.model ?? model };
  } finally {
    clearTimeout(timer);
  }
}

/** Cheap liveness probe used by the router to decide whether LLM routing is free. */
export async function strataIsLoaded(config: OrchestratorConfig): Promise<boolean> {
  try {
    const response = await fetch(`${config.strata.url}/health`, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return false;
    const data = (await response.json()) as { loaded?: boolean };
    return data.loaded === true;
  } catch {
    return false;
  }
}