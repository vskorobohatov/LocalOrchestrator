import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

/** Instruction files for model documentation. */
export interface InstructionSet {
  general: string;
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

/** Get instruction body for a workflow. */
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