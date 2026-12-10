import { PluginManifestSchema } from '@nebulaloom/protocol';
import type { DefinePluginOptions, NebulaLoomPlugin } from './types.js';

/**
 * Standard entry point to author an NebulaLoom plugin.
 * Immediately validates the plugin manifest against the strict protocol schema.
 */
export function definePlugin(options: DefinePluginOptions): NebulaLoomPlugin {
  const mergedManifest =
    options.migrations && options.migrations.length > 0
      ? {
          ...options.manifest,
          migrations: [...(options.manifest.migrations ?? []), ...options.migrations],
        }
      : options.manifest;
  const manifest = PluginManifestSchema.parse(mergedManifest);
  return {
    manifest,
    setup: options.setup,
    teardown: options.teardown,
    exportData: options.exportData,
  };
}
