/**
 * `chimera_install`: which Chimera a session runs.
 *
 * Base Chimera and the CSX fork are different builds with different tools; this
 * lists what is on the machine and moves a session from one to the other. A
 * machine that is open is closed by the switch, so unsaved input stops it.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import type { Guard } from "../policy.ts";

import type { Sessions } from "../session.ts";
import { ANY_OUTPUT, answer } from "./shared.ts";

interface InstallTool {
  action: "list" | "use";
  install?: string;
}

export function installTool(sessions: Sessions, guard: Guard): Info {
  return {
    name: "install",
    output: ANY_OUTPUT,
    description:
      "Which Chimera to run: list the builds found on this machine (base and the CSX fork) with the release or commit " +
      'each folder names, or move this session to one by kind ("csx", "base"), by release ("1.7.0"), by commit, or by ' +
      "its folder name. The switch stops this session's server; a machine with unsaved changes stops it first.",
    input: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "use"] },
        install: {
          type: "string",
          description: 'use: "csx", "base", a release such as "1.7.0", a commit, or the folder name from list.',
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: { pinned: false, description: "Chimera: list the builds found, or switch to one." },
    },
    async execute(rawInput, context) {
      const input = rawInput as InstallTool;
      const sessionID = String(context.sessionID);

      if (input.action === "list") {
        const state = sessions.state(sessionID);
        const installs = state.paths.installs;
        const current = state.paths.install;
        return {
          output: {
            current: current ? { label: current.label, kind: current.kind, root: current.root } : undefined,
            installs: installs.map((install) => ({
              label: install.label,
              kind: install.kind,
              root: install.root,
              binary: install.binary,
              cores: install.cores,
              version: install.version,
              revision: install.revision,
              current: current?.label === install.label,
            })),
          },
          content: answer(
            installs.length
              ? installs
                  .map(
                    (install) =>
                      `  ${install.kind.padEnd(6)} ${install.label}` +
                      `${install.version ? `  ${install.version}` : install.revision ? `  ${install.revision}` : ""}` +
                      `${current?.label === install.label ? "  (this session)" : ""}\n` +
                      `         ${install.binary}${install.cores ? `\n         cores: ${install.cores}` : ""}`,
                  )
                  .join("\n")
              : "No Chimera build was found. Set the plugin's \"binary\" or \"installs\" option.",
          ),
        };
      }

      if (!input.install) {
        throw new Error(
          'chimera_install use needs an install: "csx", "base", a release such as "1.7.0", a commit, or a folder name.',
        );
      }
      await guard.edit(sessionID, "chimera_install", { install: input.install });
      const { state, install } = await sessions.useInstall(sessionID, input.install);
      let line = `now running ${install ? `${install.kind} ${install.label}${install.version ? ` (${install.version})` : install.revision ? ` (${install.revision})` : ""}` : input.install}`;
      try {
        const { facts } = await sessions.refresh(sessionID);
        line += facts.machine_open
          ? `; the machine is open on ${String(facts.project ?? "a project")}`
          : "; no machine is open";
      } catch (error) {
        line += `; it did not answer: ${error instanceof Error ? error.message : String(error)}`;
      }
      return {
        output: {
          install: install ? { label: install.label, kind: install.kind } : undefined,
          binary: state.paths.binary,
        },
        content: answer(line),
      };
    },
  };
}
