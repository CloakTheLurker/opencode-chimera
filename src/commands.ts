/**
 * Three commands, for the three things a person asks for most: where the
 * machine is, which Chimera this session talks to, and save it.
 *
 * A command here does what OpenCode's own do: it hands the session a prompt, in
 * the shape the host delivers a slash command, so the model does the work with
 * the tools it has and the person sees the answer.
 */

import type { CommandInvocation } from "@opencode/plugin/promise/command";

export interface CommandDeps {
  /** Sends the prompt into the session that typed the command. */
  prompt: (input: {
    sessionID: string;
    text: string;
    prompt: CommandInvocation["prompt"];
    delivery: CommandInvocation["delivery"];
  }) => Promise<unknown>;
}

const STATUS_TEXT =
  "Report where Chimera is now. Call chimera_status and answer in at most four lines: the project and whether " +
  "it is saved, the frame and the movie's length, paused or playing and whether changes are allowed, and the " +
  "build and channel (window or headless) this session has. If no machine is open, say so and name the call " +
  "that opens one. Do not change anything.";

function modeText(argument: string): string {
  const wanted = argument.trim().toLowerCase();
  if (wanted === "auto" || wanted === "window" || wanted === "headless") {
    return (
      `Switch this session to Chimera mode "${wanted}" with chimera_mode { "mode": "${wanted}" }, then report ` +
      "what it became: the build, the channel, and whether a machine is open. If the switch is refused because a " +
      "machine has unsaved input, say which project and that chimera_project with action save would allow it. " +
      "Do not open or change anything else."
    );
  }
  return (
    "Say which Chimera this session talks to: call chimera_status and report its mode, channel and build. Then " +
    "say that it can be switched with /chimera-mode followed by auto, window or headless. Change nothing unless " +
    "asked."
  );
}

const SAVE_TEXT =
  "Save the Chimera project that is open: call chimera_project { \"action\": \"save\" }. If the project was never " +
  "saved and the tool needs a path, ask for one instead of guessing. If no machine is open, say so. Report the " +
  "path it was saved to.";

export function commandDefinitions(deps: CommandDeps): {
  name: string;
  description: string;
  execute: (invocation: CommandInvocation) => Promise<void>;
}[] {
  const deliver = (build: (invocation: CommandInvocation) => string) => {
    return async (invocation: CommandInvocation): Promise<void> => {
      await deps.prompt({
        sessionID: String(invocation.sessionID),
        text: build(invocation),
        prompt: invocation.prompt,
        delivery: invocation.delivery,
      });
    };
  };

  return [
    {
      name: "chimera-status",
      description: "Where the Chimera machine is: project, frame, paused, changes, build",
      execute: deliver(() => STATUS_TEXT),
    },
    {
      name: "chimera-mode",
      description: "Which Chimera this session talks to [auto|window|headless]",
      execute: deliver((invocation) => modeText(invocation.prompt.text ?? "")),
    },
    {
      name: "chimera-save",
      description: "Save the open Chimera project",
      execute: deliver(() => SAVE_TEXT),
    },
  ];
}
