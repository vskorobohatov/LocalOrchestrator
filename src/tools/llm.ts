import type { OrchestratorConfig } from "../config.js";

export interface TextResult {
  text?: string;
  model: string;
  /** Set when the model asked to be re-run on a more capable profile instead of answering. */
  escalated?: boolean;
  escalateReason?: string;
}

export interface TextJobOptions {
  /** Offer the escalate tool so the model can request a more capable model. */
  allowEscalation?: boolean;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string;
      tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
    };
  }>;
  model?: string;
}

const ESCALATE_TOOL = {
  type: "function" as const,
  function: {
    name: "escalate",
    description:
      "Call this instead of answering when the request needs a more capable model than you can reliably provide: complex reasoning, coding, deep analysis, or long-form writing. Provide a short reason.",
    parameters: {
      type: "object" as const,
      properties: { reason: { type: "string", description: "Why this request needs a more capable model" } },
      required: ["reason"] as string[],
    },
  },
};

/** Chat completion against strata's OpenAI-compatible endpoint. Non-streaming in v1. */
export async function runTextJob(
  config: OrchestratorConfig,
  prompt: string,
  options: TextJobOptions = {},
): Promise<TextResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.strata.request_timeout_seconds * 1000);
  try {
    let model = "default";
    try {
      const modelsResponse = await fetch(`${config.strata.url}/v1/models`, {
        headers: { Authorization: `Bearer ${config.strata.api_key}` },
        signal: AbortSignal.timeout(5_000),
      }).catch(() => null);
      if (modelsResponse !== null && modelsResponse.ok) {
        const data = (await modelsResponse.json()) as { data?: Array<{ id?: string }> };
        model = data.data?.[0]?.id ?? model;
      }
    } catch {
      // Model discovery is best effort; the completion below reports real failures.
    }

    const allowEscalation = options.allowEscalation === true;
    const systemPrompt = allowEscalation
      ? "You are a helpful assistant on a home AI server. Answer concisely and directly when you can. " +
        "Only call the escalate tool when the request genuinely needs a more capable model - " +
        "complex reasoning, coding, deep analysis, or long-form writing."
      : "You are a helpful assistant on a home AI server. Answer concisely.";
    const requestBody: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: prompt },
      ],
    };
    if (allowEscalation) {
      requestBody.tools = [ESCALATE_TOOL];
      requestBody.tool_choice = "auto";
    }

    const response = await fetch(`${config.strata.url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.strata.api_key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
    // Models without tool-calling support reject the tools parameter - retry once plainly.
    let finalResponse = response;
    if (!response.ok && allowEscalation && response.status >= 400 && response.status < 500) {
      await response.text().catch(() => "");
      delete requestBody.tools;
      delete requestBody.tool_choice;
      finalResponse = await fetch(`${config.strata.url}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.strata.api_key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
    }
    if (!finalResponse.ok) {
      const body = await finalResponse.text().catch(() => "");
      throw new Error(`strata chat failed (${finalResponse.status}): ${body.slice(0, 300)}`);
    }
    const data = (await finalResponse.json()) as ChatCompletionResponse;
    const message = data.choices?.[0]?.message;

    const escalateCall = message?.tool_calls?.find((call) => call.function?.name === "escalate");
    if (escalateCall !== undefined && allowEscalation) {
      let reason = "model requested a more capable model";
      try {
        const args = JSON.parse(escalateCall.function?.arguments ?? "{}") as { reason?: string };
        if (typeof args.reason === "string" && args.reason.length > 0) reason = args.reason;
      } catch {
        // Malformed arguments - the generic reason stands.
      }
      return { model: data.model ?? model, escalated: true, escalateReason: reason };
    }

    const text = message?.content;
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