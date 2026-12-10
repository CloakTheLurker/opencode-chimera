/**
 * `chimera_mode`: a window or a machine of the agent's own.
 *
 * In `window` mode the plugin attaches to the person's running Chimera, which
 * shows every step and keeps its own tick box over changes. In `headless` mode
 * it opens its own machine with the cores and games folders. `auto` tries the
 * window first and falls back. Switching stops this session's server; a machine
 * with unsaved input stops it first.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import type { Mode, Sessions } from "../session.ts";
import { ANY_OUTPUT, answer } from "./shared.ts";

interface ModeTool {
  mode: Mode;
}

const DESCRIPTIONS: Record<Mode, string> = {
  auto: "attach to a window when one is serving, else open a machine of its own",
  window: "attach to the person's running Chimera, over its local pipe",
  headless: "open a machine of the agent's own, with the cores and games folders",
};

export function modeTool(sessions: Sessions): Info {
  return {
    name: "mode",
    output: ANY_OUTPUT,
    description:
      "Which Chimera this session talks to: auto (a window when one is serving, else a machine of its own), " +
      "window (the person's running Chimera, where they see every step), or headless (a machine of the agent's own). " +
      "Switching stops this session's server; a machine with unsaved input stops it first.",
    input: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["auto", "window", "headless"], description: "The mode to use from now on." },
      },
      required: ["mode"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: { pinned: false, description: "Chimera: window, headless, or auto." },
    },
    async execute(rawInput, context) {
      const input = rawInput as ModeTool;
      const sessionID = String(context.sessionID);
      const mode = input.mode;
      if (!mode || !(mode in DESCRIPTIONS)) {
        throw new Error('chimera_mode needs a mode: "auto", "window" or "headless".');
      }

      const { state } = await sessions.useMode(sessionID, mode);
      let line = `mode ${mode}: ${DESCRIPTIONS[mode]}`;

      try {
        const { facts } = await sessions.refresh(sessionID);
        if (facts.machine_open === true) {
          line += `\nnow on ${String(facts.project ?? "a project")}, frame ${String(facts.frame ?? "?")}`;
        } else if (state.idleText) {
          line += `\nit answers: ${state.idleText}`;
        }
      } catch (error) {
        line += `\nit did not answer: ${error instanceof Error ? error.message : String(error)}`;
      }

      return {
        output: { mode, build: state.build, idle: state.idleText, facts: state.facts },
        content: answer(line),
      };
    },
  };
}
