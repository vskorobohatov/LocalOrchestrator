import type { WorkflowTemplate } from "../tools/image.js";
import { workflowInstruction, type InstructionSet } from "../instructions.js";

/**
 * The "router" is no longer a separate decision pass: the answering LLM call IS the
 * routing decision (single-pass pipeline). This module builds the tool definitions
 * and the system prompt from the `instructions/` markdown files, so the model chooses
 * a service by MEANING - which works in any user language, unlike keyword matching.
 */

/** Type alias (not interface) so tool definitions stay assignable to Record<string, unknown> payloads. */
export type ToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

/**
 * Tool names must survive every OpenAI-compatible backend's validator, so anything
 * outside [a-zA-Z0-9_] becomes an underscore ("krea2-turbo" -> "image_krea2_turbo").
 */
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

/**
 * One tool per image workflow plus (optionally) escalate. Answering a question needs
 * no tool: a plain text reply IS the answer.
 */
export function buildTools(workflows: WorkflowTemplate[], allowEscalation: boolean): ToolDefinition[] {
  const tools: ToolDefinition[] = workflows.map((workflow) => ({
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
  }));
  if (allowEscalation) tools.push(ESCALATE_TOOL);
  return tools;
}

/**
 * The system prompt: orchestration rules (general.md), then the documentation of
 * every service - text answering plus one section per image workflow, each taken
 * from its instruction file with a graceful fallback to the workflow description.
 */
export function buildSystemPrompt(instructions: InstructionSet, workflows: WorkflowTemplate[]): string {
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
  return sections.join("\n\n---\n\n");
}