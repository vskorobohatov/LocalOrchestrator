import type { OrchestratorConfig } from "../config.js";

export type ToolKind = "image" | "text";

export interface RoutingDecision {
  tool: ToolKind;
  /** Workflow template name when tool is "image". */
  workflow?: string;
  /** The prompt handed to the tool (verbatim user text in v1). */
  prompt: string;
  /** How the decision was made, for the GUI's progress display. */
  reason: string;
}

const IMAGE_KEYWORDS = [
  "draw", "drawing", "paint", "painting", "generate an image", "generate image",
  "create an image", "create image", "make an image", "make image", "picture of",
  "photo of", "photograph of", "image of", "illustration of", "render an image",
  "art of", "concept art", "wallpaper", "portrait of", "sketch of",
];

/** Stage 1: free keyword rules. Covers the obvious cases with zero VRAM cost. */
export function routeByRules(prompt: string, workflows: string[]): RoutingDecision | null {
  const lowered = prompt.toLowerCase();
  const hit = IMAGE_KEYWORDS.some((keyword) => lowered.includes(keyword));
  if (!hit) return null;
  return {
    tool: "image",
    workflow: workflows[0],
    prompt,
    reason: "matched image-intent keywords",
  };
}

export interface LlmRouterDeps {
  config: OrchestratorConfig;
  /** True when strata is already loaded - LLM routing must not trigger a model load. */
  strataLoaded: boolean;
  workflows: string[];
}

/**
 * Stage 2: ask strata (when it is already up) to pick a tool via native OpenAI
 * tool-calling. Never loads a model just to route - that would cost minutes of
 * VRAM churn for a decision the rules usually make for free.
 */
export async function routeByLlm(prompt: string, deps: LlmRouterDeps): Promise<RoutingDecision | null> {
  if (!deps.strataLoaded || !deps.config.router.llm_routing_when_loaded) return null;
  const tools = [
    {
      type: "function" as const,
      function: {
        name: "answer_text",
        description: "Answer a question or hold a conversation in text. Use for anything that is not an image request.",
        parameters: { type: "object", properties: {}, required: [] },
      },
    },
    ...deps.workflows.map((name) => ({
      type: "function" as const,
      function: {
        name: `workflow_${name}`,
        description: `Generate an image with the "${name}" workflow.`,
        parameters: {
          type: "object" as const,
          properties: { prompt: { type: "string", description: "The image prompt to send to the workflow" } },
          required: ["prompt"] as string[],
        },
      },
    })),
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`${deps.config.strata.url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deps.config.strata.api_key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [
          { role: "system", content: "You route user requests to tools. Call exactly one tool. Image requests go to a workflow_* tool; everything else goes to answer_text." },
          { role: "user", content: prompt },
        ],
        tools,
        tool_choice: "auto",
        max_tokens: 300,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: string; arguments?: string } }> } }>;
    };
    const call = data.choices?.[0]?.message?.tool_calls?.[0]?.function;
    if (call?.name === undefined) return null;
    if (call.name === "answer_text") {
      return { tool: "text", prompt, reason: "LLM router chose answer_text" };
    }
    const workflow = call.name.replace(/^workflow_/, "");
    if (deps.workflows.includes(workflow)) {
      let imagePrompt = prompt;
      try {
        const args = JSON.parse(call.arguments ?? "{}") as { prompt?: string };
        if (typeof args.prompt === "string" && args.prompt.length > 0) imagePrompt = args.prompt;
      } catch {
        // Malformed arguments - fall back to the raw user text.
      }
      return { tool: "image", workflow, prompt: imagePrompt, reason: `LLM router chose ${call.name}` };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Full routing pipeline: rules first, LLM only when it is free to answer. */
export async function route(prompt: string, deps: LlmRouterDeps): Promise<RoutingDecision> {
  const byRules = routeByRules(prompt, deps.workflows);
  if (byRules !== null) return byRules;
  const byLlm = await routeByLlm(prompt, deps);
  if (byLlm !== null) return byLlm;
  // Default: text. An image request that neither stage caught still gets an answer,
  // and the user can re-ask with clearer wording.
  return { tool: "text", prompt, reason: "no image intent detected; defaulting to text" };
}