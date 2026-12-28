import type { OrchestratorConfig } from "../config.js";

/** OpenAI-style content parts - image_url parts feed attachments to vision-capable models. */
export interface TextPart {
  type: "text";
  text: string;
}

export interface ImagePart {
  type: "image_url";
  image_url: { url: string };
}

export type ContentPart = TextPart | ImagePart;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatResult {
  /** All text content produced during the call (empty when the model went straight to a tool). */
  text: string;
  model: string;
  /** The first tool call the model made, if any. */
  toolCall?: ToolCall;
}

export interface ChatOptions {
  messages: ChatMessage[];
  /** OpenAI-format tool definitions. */
  tools?: Array<Record<string, unknown>>;
  /** Invoked for every streaming text chunk as it arrives. */
  onDelta?: (chunk: string) => void;
  /** Aborts the request (job cancellation). */
  signal?: AbortSignal;
}

interface ToolCallFragment {
  name: string;
  args: string;
}

async function discoverModel(config: OrchestratorConfig): Promise<string> {
  try {
    const response = await fetch(`${config.strata.url}/v1/models`, {
      headers: { Authorization: `Bearer ${config.strata.api_key}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return "default";
    const data = (await response.json()) as { data?: Array<{ id?: string }> };
    return data.data?.[0]?.id ?? "default";
  } catch {
    // Model discovery is best effort; the completion below reports real failures.
    return "default";
  }
}

interface SseChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{ index?: number; function?: { name?: string; arguments?: string } }>;
    };
  }>;
}

/**
 * Reads an OpenAI-style SSE stream: forwards text deltas to onDelta as they arrive
 * and reassembles tool calls, which stream in fragments (name first, then argument
 * pieces keyed by index).
 */
async function consumeSse(response: Response, onDelta: ((chunk: string) => void) | undefined): Promise<{ text: string; toolCalls: ToolCallFragment[] }> {
  if (response.body === null) throw new Error("strata chat returned no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  const toolCalls: ToolCallFragment[] = [];
  const toolIndex = new Map<number, ToolCallFragment>();

  const handleFrame = (frame: string): void => {
    for (const line of frame.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload.length === 0 || payload === "[DONE]") continue;
      let chunk: SseChunk;
      try {
        chunk = JSON.parse(payload) as SseChunk;
      } catch {
        continue; // Skip keep-alives and malformed frames rather than killing the stream.
      }
      const delta = chunk.choices?.[0]?.delta;
      if (delta === undefined) continue;
      if (typeof delta.content === "string" && delta.content.length > 0) {
        text += delta.content;
        onDelta?.(delta.content);
      }
      for (const call of delta.tool_calls ?? []) {
        const index = call.index ?? 0;
        let entry = toolIndex.get(index);
        if (entry === undefined) {
          entry = { name: "", args: "" };
          toolIndex.set(index, entry);
          toolCalls.push(entry);
        }
        if (typeof call.function?.name === "string") entry.name += call.function.name;
        if (typeof call.function?.arguments === "string") entry.args += call.function.arguments;
      }
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
    // SSE frames end at a blank line; a trailing partial frame stays buffered.
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      handleFrame(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.trim().length > 0) handleFrame(buffer);
  return { text, toolCalls: toolCalls.filter((call) => call.name.length > 0) };
}

/**
 * Streaming chat completion against strata's OpenAI-compatible endpoint.
 * This single call IS the routing decision in the single-pass pipeline: the model
 * either answers with text (streamed via onDelta), calls an image workflow tool,
 * or calls escalate.
 */
export async function runChatCompletion(config: OrchestratorConfig, options: ChatOptions): Promise<ChatResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.strata.request_timeout_seconds * 1000);
  const signal = options.signal === undefined ? controller.signal : AbortSignal.any([controller.signal, options.signal]);
  try {
    const model = await discoverModel(config);
    const requestBody: Record<string, unknown> = {
      model,
      messages: options.messages,
      stream: true,
    };
    const withTools = options.tools !== undefined && options.tools.length > 0;
    if (withTools) {
      requestBody.tools = options.tools;
      requestBody.tool_choice = "auto";
    }

    const post = (): Promise<Response> =>
      fetch(`${config.strata.url}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.strata.api_key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal,
      });

    let response = await post();
    // Models without tool-calling support reject the tools parameter - retry once plainly.
    if (!response.ok && withTools && response.status >= 400 && response.status < 500) {
      await response.text().catch(() => "");
      delete requestBody.tools;
      delete requestBody.tool_choice;
      response = await post();
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`strata chat failed (${response.status}): ${body.slice(0, 300)}`);
    }

    const { text, toolCalls } = await consumeSse(response, options.onDelta);
    const first = toolCalls[0];
    if (first !== undefined) {
      let args: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(first.args.length > 0 ? first.args : "{}") as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      } catch {
        // Malformed arguments - an empty object lets the pipeline apply its defaults.
      }
      return { text, model, toolCall: { name: first.name, arguments: args } };
    }
    if (text.trim().length === 0) throw new Error("strata returned an empty response");
    return { text, model };
  } finally {
    clearTimeout(timer);
  }
}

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