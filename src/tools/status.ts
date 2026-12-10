/**
 * `chimera_status`: where the machine is, in one small answer.
 *
 * It never fails on an empty machine. "No project is open" is a state the agent
 * has to act on, not an error, and the answer says which call opens one.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import type { Sessions } from "../session.ts";
import { ANY_OUTPUT, NAMESPACE, answer, numberOrDash } from "./shared.ts";

export function statusTool(sessions: Sessions): Info {
  return {
    name: "status",
    output: ANY_OUTPUT,
    description:
      "Where Chimera is right now: the project and whether it is saved, the frame and the movie's length, " +
      "whether the machine is paused, whether changes are allowed, the picture's size, the buttons, and the " +
      "branches that exist. Call it first, and again after anything that moves the machine. " +
      "If no machine is open it says so and which call opens one.",
    input: { type: "object", properties: {}, additionalProperties: false },
    options: {
      namespace: NAMESPACE.name,
      codemode: {
        pinned: true,
        description: "Chimera: where the machine is. Start here, and after every move.",
      },
    },
    async execute(_input, context) {
      const sessionID = String(context.sessionID);
      const { state } = await sessions.refresh(sessionID);
      const facts = state.facts ?? {};

      if (facts.machine_open !== true) {
        const idle = state.idleText ?? "No project is open in Chimera.";
        return {
          output: {
            machine_open: false,
            changes_allowed: facts.changes_allowed ?? true,
            mode: state.mode,
            channel: state.channel,
            build: state.build,
            idle,
            next: 'Call chimera_raw { "tool": "list_cores" }, then chimera_raw { "tool": "open_game", "arguments": { ... } } or open_project.',
          },
          content: answer(
            `${idle}\n` +
              `No machine is open. This session is ${state.channel ?? state.mode} on ${state.build ?? "an unknown build"}. ` +
              `Next: chimera_raw with tool "list_cores", then "open_game" or "open_project". ` +
              (state.channel === "window"
                ? "A window opens its own project (File > Open); the person starts its server with Tools > MCP Server... > Start."
                : 'A windowless machine opens one with chimera_project { "action": "open_project" } or "open_game".'),
          ),
        };
      }

      const branches = await safeBranches(sessions, sessionID);
      const lines = [
        `${facts.project ?? "a project"}${facts.core ? ` (${facts.core}${facts.system ? `, ${facts.system}` : ""})` : ""}` +
          `${facts.project_file ? ` from ${facts.project_file}` : ""}` +
          `${facts.unsaved_changes ? ", UNSAVED changes" : ""}`,
        `frame ${numberOrDash(facts.frame)} of ${numberOrDash(facts.movie_length)}, ${facts.paused === false ? "playing" : "paused"}` +
          `, changes ${facts.changes_allowed === false ? "REFUSED by the window's tick box" : "allowed"}`,
        `picture ${numberOrDash(facts.picture?.width)}x${numberOrDash(facts.picture?.height)}` +
          `, buttons ${(facts.buttons ?? []).length}` +
          `, branches ${branches === undefined ? "?" : branches}` +
          `, ${state.channel ?? state.mode} on ${state.build ?? "an unknown build"}`,
      ];

      return {
        output: {
          machine_open: true,
          mode: state.mode,
          channel: state.channel,
          build: state.build,
          project: facts.project,
          project_file: facts.project_file,
          unsaved_changes: facts.unsaved_changes === true,
          core: facts.core,
          system: facts.system,
          frame: facts.frame,
          movie_length: facts.movie_length,
          paused: facts.paused !== false,
          changes_allowed: facts.changes_allowed !== false,
          picture: facts.picture,
          buttons: facts.buttons ?? [],
          axes: facts.axes ?? [],
          branches,
        },
        content: answer(lines.join("\n")),
      };
    },
  };
}

/** How many branches exist, when the machine has a movie behind it. */
async function safeBranches(sessions: Sessions, sessionID: string): Promise<number | undefined> {
  try {
    const { client } = await sessions.connect(sessionID);
    const listed = await client.callJson<{ branches?: unknown[] }>("list_branches");
    return Array.isArray(listed.branches) ? listed.branches.length : undefined;
  } catch {
    return undefined;
  }
}
