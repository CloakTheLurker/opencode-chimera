/**
 * `chimera_raw`: any tool the server lists, called by name.
 *
 * It exists so a new engine tool needs no plugin release, and so a composite
 * that lags behind the server never blocks the work. The name is checked
 * against the server's own list, so a typo fails here with the names that would
 * work, instead of inside the engine.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import type { Guard } from "../policy.ts";

import type { Sessions } from "../session.ts";
import { ANY_OUTPUT, answer, writeShot, type Shot } from "./shared.ts";

interface RawInput {
  tool: string;
  arguments?: Record<string, unknown>;
}

const LOOK_TOOLS = new Set([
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
  "search_results",
]);

export function rawTool(sessions: Sessions, guard: Guard): Info {
  return {
    name: "raw",
    output: ANY_OUTPUT,
    description:
      "Call any Chimera MCP tool by its own name, with its own arguments, when no composite does what you need. " +
      "The answer is the server's text unchanged, plus any picture written to a file. " +
      "Use chimera_status and chimera_look first; they are cheaper. Look-only tools here: " +
      [...LOOK_TOOLS].join(", ") +
      ".",
    input: {
      type: "object",
      properties: {
        tool: { type: "string", description: "The tool's name, as the server lists it." },
        arguments: {
          type: "object",
          additionalProperties: true,
          description: "The tool's arguments, exactly as its schema describes them.",
        },
      },
      required: ["tool"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: {
        pinned: false,
        description: "Chimera: any engine tool by name, when no composite fits.",
      },
    },
    async execute(rawInput, context) {
      const input = rawInput as RawInput;
      const tool = typeof input.tool === "string" ? input.tool.trim() : "";
      if (!tool) throw new Error("chimera_raw needs a tool name.");

      const sessionID = String(context.sessionID);
      const { state, client } = await sessions.connect(sessionID);
      const offered = client.tools().map((entry) => entry.name);
      if (offered.length > 0 && !offered.includes(tool)) {
        throw new Error(
          `Chimera has no tool called "${tool}". It has: ${offered.join(", ")}.`,
        );
      }

      const args =
        input.arguments && typeof input.arguments === "object" ? input.arguments : {};
      if (!guard.looks(tool)) await guard.edit(sessionID, "chimera_raw", { tool });
      const result = await client.call(tool, args);

      const shots: Shot[] = [];
      for (const image of result.images) {
        const frame = typeof state.facts?.frame === "number" ? state.facts.frame : 0;
        shots.push(await writeShot(state, frame, image));
      }

      const pictureLines = shots.length
        ? `\n${shots.map((shot) => `picture at ${shot.path}`).join("\n")}`
        : "";

      return {
        output: {
          tool,
          json: result.json,
          text: result.text,
          pictures: shots.map((shot) => shot.path),
          isLook: LOOK_TOOLS.has(tool),
        },
        content: answer(`${tool}: ${result.text || "(no text)"}${pictureLines}`, shots),
      };
    },
  };
}
