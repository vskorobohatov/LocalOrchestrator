export interface PluginInfo {
  id: string;
  name: string;
  description: string;
  version: string;
  tools: string[];
  keyConfigured: boolean;
  setupHint?: string;
  enabled: boolean;
}

export interface PluginTestResult {
  ok: boolean;
  summary?: string;
  preview?: string;
  error?: string;
}