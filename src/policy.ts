/**
 * What the agent may do, and who decides.
 *
 * Looking is always allowed. Changing the movie goes through the plugin's
 * `allow` option: `ask` puts the call to OpenCode's own permission system, so
 * the person allows it once and may save the rule; `always` is for a headless
 * machine of the agent's own; `read-only` refuses the change and says which
 * option allows it. With a window attached, the person's tick box is still the
 * real gate, and the server's refusal is repeated unchanged.
 */

import type { Allow } from "./session.ts";

/** Engine tools that change nothing: the movie, the machine and its files stay as they are. */
export const ENGINE_LOOK_TOOLS = new Set([
  "status",
  "controls",
  "get_input",
  "screenshot",
  "list_memory",
  "read_memory",
  "registers",
  "list_properties",
  "get_property",
  "list_branches",
  "list_markers",
  "server_info",
  "list_cores",
  "describe_core",
  "lua_functions",
  "lua_console",
  "lua_scripts",
  "list_freezes",
  "try_input",
]);

export interface Guard {
  readonly allow: Allow;
  /**
   * Allows an edit, asks for it, or refuses it. Call it right before the first
   * engine call that changes anything, never after.
   */
  edit(sessionID: string, tool: string, detail?: Record<string, unknown>): Promise<void>;
  /** True when this engine tool changes nothing, so `raw` may call it unguarded. */
  looks(tool: string): boolean;
}

/** The assertion OpenCode publishes for an approval; absent in tests. */
export type AssertPermission = (input: Record<string, unknown>) => Promise<void>;

export function makeGuard(allow: Allow, assert?: AssertPermission): Guard {
  return {
    allow,
    looks: (tool) => ENGINE_LOOK_TOOLS.has(tool),
    async edit(sessionID, tool, detail) {
      if (allow === "always") return;
      if (allow === "read-only") {
        throw new Error(
          `The Chimera plugin is read-only, so ${tool} cannot change anything. ` +
            'Ask the person to set the plugin option "allow" to "ask" or "always".',
        );
      }
      if (!assert) return;
      // The host's own resolver answers `allow` for an action no rule names, so
      // `ask` only asks while the config holds a rule:
      //   "permissions": [{ "action": "chimera.edit", "resource": "chimera_*", "effect": "ask" }]
      // The resource is always the exposed tool name, which is what a person sees.
      await assert({
        sessionID,
        action: "chimera.edit",
        resources: [tool],
        save: [tool],
        metadata: { plugin: "opencode-chimera", tool, ...(detail ?? {}) },
      });
    },
  };
}

/** The guard that refuses every edit, for tests that only read. */
export const readOnlyGuard: Guard = makeGuard("read-only");
