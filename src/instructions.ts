import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * The `instructions/` directory: one markdown file per capability, written FOR the
 * model. These files are the model's documentation of what it can do - the router
 * inlines them into the system prompt so tool choice is a semantic decision that
 * works in any user language (no keyword matching).
 */
export interface InstructionSet {
  /** general.md - orchestration rules, prepended to every system prompt. */
  general: string;
  /** body of instructions/<key>.md keyed by filename without extension. */
  bodies: Map<string, string>;
}

export function loadInstructions(instructionsDir: string): InstructionSet {
  const bodies = new Map<string, string>();
  if (existsSync(instructionsDir)) {
    for (const entry of readdirSync(instructionsDir).sort()) {
      if (!entry.endsWith(".md")) continue;
      const key = entry.replace(/\.md$/, "");
      if (key === "general") continue;
      try {
        bodies.set(key, readFileSync(path.join(instructionsDir, entry), "utf8"));
      } catch {
        // An unreadable file must not stop the service; its service falls back to the description.
      }
    }
  }
  const generalPath = path.join(instructionsDir, "general.md");
  const general = existsSync(generalPath) ? safeRead(generalPath) : "";
  return { general, bodies };
}

function safeRead(filePath: string): string {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

/**
 * Instruction body for a workflow: the meta-declared file wins, then the naming
 * convention `image-<workflow>.md`. Null when neither exists - callers fall back
 * to the workflow's one-line description.
 */
export function workflowInstruction(instructions: InstructionSet, workflow: { name: string; instructionFile?: string }): string | null {
  const candidates: string[] = [];
  if (workflow.instructionFile !== undefined && workflow.instructionFile.trim().length > 0) {
    candidates.push(workflow.instructionFile.trim().replace(/\.md$/, ""));
  }
  candidates.push(`image-${workflow.name}`);
  for (const key of candidates) {
    const body = instructions.bodies.get(key);
    if (body !== undefined && body.trim().length > 0) return body;
  }
  return null;
}