import type { OrchestratorConfig } from "../config.js";
import type { PluginStore } from "../store/plugins.js";
import { WebSearchPlugin } from "./webSearch.js";
import type { Plugin, PluginDescriptor, PluginToolDefinition } from "./types.js";

export class PluginRegistry {
  private readonly plugins: Plugin[];

  constructor(
    config: OrchestratorConfig,
    private readonly store: PluginStore,
  ) {
    this.plugins = [new WebSearchPlugin(config)];
  }

  describeAll(userId: string): Array<PluginDescriptor & { enabled: boolean }> {
    return this.plugins.map((plugin) => ({
      ...plugin.descriptor,
      keyConfigured: plugin.keyConfigured(),
      ...(plugin.setupHint === undefined ? {} : { setupHint: plugin.setupHint }),
      enabled: this.store.isEnabled(userId, plugin.descriptor.id),
    }));
  }

  get(id: string): Plugin | undefined {
    return this.plugins.find((plugin) => plugin.descriptor.id === id);
  }

  isEnabled(userId: string, id: string): boolean {
    return this.store.isEnabled(userId, id);
  }

  setEnabled(userId: string, id: string, enabled: boolean): void {
    this.store.setEnabled(userId, id, enabled);
  }

  toolDefinitions(userId: string): PluginToolDefinition[] {
    return this.plugins
      .filter((plugin) => this.isEnabled(userId, plugin.descriptor.id))
      .flatMap((plugin) => plugin.toolDefinitions());
  }

  instructions(userId: string): string[] {
    return this.plugins.filter((plugin) => this.isEnabled(userId, plugin.descriptor.id)).map((plugin) => plugin.instruction);
  }

  resolveTool(userId: string, toolName: string): Plugin | undefined {
    return this.plugins.find(
      (plugin) =>
        this.isEnabled(userId, plugin.descriptor.id) &&
        plugin.toolDefinitions().some((tool) => tool.function.name === toolName),
    );
  }
}