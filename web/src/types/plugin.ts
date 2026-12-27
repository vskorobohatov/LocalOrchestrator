export interface Plugin {
  id: string;
  name: string;
  description: string;
  version: string;
  execute: (params: Record<string, unknown>) => Promise<unknown>;
}