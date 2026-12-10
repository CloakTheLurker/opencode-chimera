/**
 * `chimera_guide`: the method, as a tool result.
 *
 * The text is registered as the `chimera-tas` skill too, and a client whose
 * skill list works loads it there. This session's model could not: the skill
 * tool answered "not available" in both a Vibe session and an OpenCode one, and
 * a method a model cannot read is no method. So the same file is offered as a
 * tool: read once at the start of Chimera work, and once after a compaction.
 *
 * It reads nothing from the machine, costs no engine call, and is never refused.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import { skillText } from "../skill.ts";
import { ANY_OUTPUT, answer } from "./shared.ts";

export function guideTool(): Info {
  return {
    name: "guide",
    output: ANY_OUTPUT,
    description:
      "The method for TAS work in Chimera: the loop, lag frames and saved states, branches, how the two builds " +
      "differ, what a window keeps to itself, what a windowless machine does not have, the refusals. Read it " +
      "before the first edit in a session, and again after a long conversation has been compacted. Costs no call " +
      "to the machine.",
    input: { type: "object", properties: {}, additionalProperties: false },
    options: {
      namespace: "chimera",
      codemode: false,
    },
    async execute() {
      const skill = skillText();
      return {
        output: { path: skill.path, text: skill.content },
        content: answer(skill.content),
      };
    },
  };
}
