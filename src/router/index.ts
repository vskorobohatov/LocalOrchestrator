import type { WorkflowTemplate } from "../tools/image.js";
import { workflowInstruction, type InstructionSet } from "../instructions.js";

/** Type alias for tool definitions. */
export type ToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

/** Tool names must be valid for OpenAI-compatible backends. */
export function toolNameFor(workflowName: string): string {
  return `image_${workflowName.replace(/[^a-zA-Z0-9_]/g, "_")}`.slice(0, 64);
}

export function workflowForToolName(workflows: WorkflowTemplate[], toolName: string): WorkflowTemplate | null {
  return workflows.find((workflow) => toolNameFor(workflow.name) === toolName) ?? null;
}

export const ESCALATE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "escalate",
    description:
      "Call this instead of answering when the request needs a more capable model than you can reliably provide: complex reasoning, coding, deep analysis, or long-form writing. Provide a short reason.",
    parameters: {
      type: "object",
      properties: { reason: { type: "string", description: "Why this request needs a more capable model" } },
      required: ["reason"],
    },
  },
};

/** Build tool definitions for workflows plus any enabled plugin tools. */
export function buildTools(workflows: WorkflowTemplate[], allowEscalation: boolean, pluginTools: ToolDefinition[] = []): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    ...workflows.map((workflow) => ({
      type: "function" as const,
      function: {
        name: toolNameFor(workflow.name),
        description: workflow.description,
        parameters: {
          type: "object",
          properties: {
            prompt: {
              type: "string",
              description: "Optimized English prompt describing the image to generate, regardless of the user's language",
            },
            ...(workflow.acceptsInputImages
              ? {
                  use_attachments: {
                    type: "boolean",
                    description:
                      "true to edit the images attached to this message. Omit or set false to generate from scratch - when no image is attached and an image was generated earlier in this conversation, the most recent generated image is used as the edit source automatically.",
                  },
                }
              : {}),
          },
          required: ["prompt"],
        },
      },
    })),
    ...pluginTools,
  ];
  if (allowEscalation) tools.push(ESCALATE_TOOL);
  return tools;
}

/** Build system prompt from instructions, workflows and enabled plugin documentation. */
export function buildSystemPrompt(instructions: InstructionSet, workflows: WorkflowTemplate[], pluginInstructions: string[] = []): string {
  const sections: string[] = [];
  if (instructions.general.trim().length > 0) sections.push(instructions.general.trim());

  const textBody = instructions.bodies.get("text");
  if (textBody !== undefined && textBody.trim().length > 0) {
    sections.push(textBody.trim());
  } else {
    sections.push("# Service: direct text answer\n\nAnswer questions and conversation directly with plain text; call no tool.");
  }

  for (const workflow of workflows) {
    const body = workflowInstruction(instructions, workflow) ?? workflow.description;
    sections.push(body.trim());
  }
  for (const plugin of pluginInstructions) {
    if (plugin.trim().length > 0) sections.push(plugin.trim());
  }
  return sections.join("\n\n---\n\n");
}