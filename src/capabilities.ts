/**
 * What this server can do, read from its own list.
 *
 * Chimera base and the CSX fork disagree on parameters and on tools: base's
 * `get_input` needs `with_polled`, the fork always answers `polled`; base's
 * `status` needs `controls` to name the buttons; base has `try_input` and
 * `search_steps`, the fork has neither. Nothing here hardcodes a build: the
 * question is always what this server listed.
 */

import type { ChimeraClient } from "./mcp/client.ts";

interface SchemaShape {
  properties?: Record<string, unknown>;
  required?: string[];
}

function schemaOf(client: ChimeraClient, tool: string): SchemaShape | undefined {
  const list = client.tools().find((entry) => entry.name === tool);
  if (!list) return undefined;
  const schema = list.inputSchema;
  if (!schema || typeof schema !== "object") return undefined;
  return schema as SchemaShape;
}

/** True when the server lists this tool. */
export function hasTool(client: ChimeraClient, name: string): boolean {
  return client.tools().some((entry) => entry.name === name);
}

/** True when this tool takes this argument. */
export function hasParam(client: ChimeraClient, tool: string, param: string): boolean {
  const properties = schemaOf(client, tool)?.properties;
  return Boolean(properties && Object.prototype.hasOwnProperty.call(properties, param));
}

/** The tools this server does not offer, for a message that says what is missing. */
export function missingTools(client: ChimeraClient, names: readonly string[]): string[] {
  return names.filter((name) => !hasTool(client, name));
}

/** Which build is behind this client, for the session's own account of itself. */
export function buildLine(client: ChimeraClient): string {
  const info = client.serverInfo;
  return `${info?.name ?? "chimera"} ${info?.version ?? "unknown"}`;
}
