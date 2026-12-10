/**
 * `chimera_branch`: the cheap undo of a whole experiment.
 *
 * A branch keeps the movie's input and the machine as they are, to come back
 * to. It is what makes trying something safe: branch, try, and load the branch
 * if the try was worse.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import type { Guard } from "../policy.ts";

import type { Sessions } from "../session.ts";
import { ANY_OUTPUT, answer, machineOf } from "./shared.ts";

interface BranchTool {
  action: "list" | "save" | "load";
  note?: string;
  number?: number;
}

interface BranchFacts {
  number: number;
  frame?: number;
  taken?: string;
  note?: string;
  current?: boolean;
}

export function branchTool(sessions: Sessions, guard: Guard): Info {
  return {
    name: "branch",
    output: ANY_OUTPUT,
    description:
      "The project's branches: list them with their numbers and frames, save one with a note, or load one by number. " +
      "Save a branch before an experiment worth keeping, and load it when the experiment was worse.",
    input: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "save", "load"] },
        note: { type: "string", description: "save: a short note shown beside the branch." },
        number: { type: "integer", minimum: 1, description: "load: the branch's number, from list." },
      },
      required: ["action"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: { pinned: false, description: "Chimera: save, list or load a branch." },
    },
    async execute(rawInput, context) {
      const input = rawInput as BranchTool;
      const sessionID = String(context.sessionID);
      const { state, client } = await machineOf(sessions, sessionID);
      if (input.action !== "list") await guard.edit(sessionID, "chimera_branch", { action: input.action });

      if (input.action === "list") {
        const listed = await client.callJson<{ branches?: BranchFacts[] }>("list_branches");
        const branches = Array.isArray(listed.branches) ? listed.branches : [];
        return {
          output: { branches },
          content: answer(
            branches.length
              ? branches
                  .map(
                    (branch) =>
                      `  ${branch.number}${branch.current ? " (current)" : ""}  frame ${branch.frame ?? "?"}` +
                      `${branch.note ? `  ${branch.note}` : ""}${branch.taken ? `  ${branch.taken}` : ""}`,
                  )
                  .join("\n")
              : "No branches yet. chimera_branch save puts one here.",
          ),
        };
      }

      if (input.action === "save") {
        const saved = await client.callJson<{ number?: number }>("save_branch", {
          ...(input.note ? { note: input.note } : {}),
        });
        if (saved.number !== undefined) state.lastBranch = input.note ?? `#${saved.number}`;
        return {
          output: saved,
          content: answer(`saved branch ${saved.number ?? "?"}${input.note ? ` (${input.note})` : ""}`),
        };
      }

      if (input.number === undefined) throw new Error("chimera_branch load needs the branch's number.");
      const loaded = await client.callJson<Record<string, unknown>>("load_branch", { number: input.number });
      const facts = await client.callJson<Record<string, unknown>>("status");
      return {
        output: { loaded, frame: facts.frame, watches: facts.watches },
        content: answer(
          `loaded branch ${input.number}; the machine is on frame ${String(facts.frame ?? "?")}`,
        ),
      };
    },
  };
}
