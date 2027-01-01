export interface PluginToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface PluginContext {
  signal: AbortSignal;
  onProgress?: (message: string) => void;
}

export interface PluginResult {
  text: string;
  summary?: string;
}

export interface PluginDescriptor {
  id: string;
  name: string;
  description: string;
  version: string;
  tools: string[];
  keyConfigured: boolean;
  setupHint?: string;
}

export interface Plugin {
  descriptor: Omit<PluginDescriptor, "keyConfigured">;
  instruction: string;
  keyConfigured(): boolean;
  setupHint?: string;
  toolDefinitions(): PluginToolDefinition[];
  execute(toolName: string, args: Record<string, unknown>, context: PluginContext): Promise<PluginResult>;
}

export class PluginError extends Error {}