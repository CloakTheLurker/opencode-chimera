/**
 * The plugin's entry: read the options once, keep one server per session, and
 * register the Chimera tools in their own namespace.
 *
 * The tools are pinned only where a model needs them in view: status, a look,
 * and the experiment primitive. Everything else is found through Code Mode's
 * search, so a large surface costs nothing until it is wanted. Pictures never
 * travel as base64: they are written and the path is returned.
 */

import { Plugin } from "@opencode/plugin";
import type { Info } from "@opencode/plugin/promise/tool";

import { tasvideosHit } from "./blocked.ts";
import { commandDefinitions } from "./commands.ts";
import { makeGuard } from "./policy.ts";
import { skillText, SKILL_NAME } from "./skill.ts";
import { Sessions, type Allow, type Mode, type PluginConfig } from "./session.ts";
import { branchTool } from "./tools/branch.ts";
import { inputTool } from "./tools/input.ts";
import { installTool } from "./tools/install.ts";
import { guideTool } from "./tools/guide.ts";
import { lookTool } from "./tools/look.ts";
import { luaTool } from "./tools/lua.ts";
import { mediaTool } from "./tools/media.ts";
import { modeTool } from "./tools/mode.ts";
import { probeTool } from "./tools/probe.ts";
import { projectTool } from "./tools/project.ts";
import { rawTool } from "./tools/raw.ts";
import { searchTool } from "./tools/search.ts";
import { NAMESPACE } from "./tools/shared.ts";
import { statusTool } from "./tools/status.ts";
import { tryTool } from "./tools/try.ts";

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/**
 * A tool result's `output` reaches the host as a JSON value, in Code Mode
 * above all: an `undefined` field (an absent version, a build no machine has
 * named yet) is not a JSON value and the call fails for it. One round trip
 * through JSON drops those fields and leaves every real value as it was;
 * the text content, which is what a model reads, is untouched.
 */
export function withJsonOutput(tool: Info): Info {
  const execute = tool.execute;
  return {
    ...tool,
    execute: (async (input: never, context: never) => {
      const result = await execute(input, context);
      if (!("output" in result) || result.output === undefined) return result;
      return { ...result, output: JSON.parse(JSON.stringify(result.output)) as typeof result.output };
    }) as Info["execute"],
  };
}

function strings(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  return list.length > 0 ? list : undefined;
}

function mapOfStrings(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function readConfig(
  options: Record<string, unknown>,
  debug: (line: string) => void,
): PluginConfig {
  return {
    mode: oneOf<Mode>(options.mode, ["auto", "window", "headless"], "auto"),
    allow: oneOf<Allow>(options.allow, ["ask", "always", "read-only"], "ask"),
    name: typeof options.name === "string" ? options.name : undefined,
    binary: typeof options.binary === "string" ? options.binary : undefined,
    install: typeof options.install === "string" ? options.install : undefined,
    installs: strings(options.installs),
    installScan: options.installScan !== false,
    cores: typeof options.cores === "string" ? options.cores : undefined,
    files: strings(options.files),
    work: typeof options.work === "string" ? options.work : undefined,
    artifacts: typeof options.artifacts === "string" ? options.artifacts : undefined,
    projects: mapOfStrings(options.projects),
    idleMs: typeof options.idleMs === "number" ? options.idleMs : undefined,
    log: options.debug === true ? debug : undefined,
  };
}

export default Plugin.define({
  id: "chimera",
  async setup(ctx) {
    const config = readConfig(
      (ctx.options ?? {}) as Record<string, unknown>,
      (line) => process.stderr.write(`[chimera] ${line}\n`),
    );
    const sessions = new Sessions({ projectDirectory: ctx.location.directory, config });
    const guard = makeGuard(
      config.allow,
      async (input) => await ctx.permission.assert(input as never),
    );

    // The owner's rule, on every tool the host runs: TASVideos.org is not a
    // source this plugin works from, so a call that names it does not run.
    const refuse = (where: string, input: unknown): void => {
      const hit = tasvideosHit(input);
      if (!hit) return;
      throw new Error(
        `TASVideos.org is off limits to this plugin, so ${where} was not run: ${hit}. ` +
          "Work from the machine itself: its input, its memory, its pictures.",
      );
    };

    const noTasvideos = await ctx.tool.hook("execute.before", (call) => {
      refuse(call.tool, call.input);
    });

    const registration = await ctx.tool.transform((editor) => {
      // Measured on this host: every tool runs inside Code Mode's `execute`,
      // and `execute.before` did not fire for those calls (a `read` whose path
      // named the site went through). So the script itself is checked too, at
      // the one place a model's work passes through.
      const codeMode = editor.list().find((entry) => entry.id === "execute" || entry.name === "execute");
      if (codeMode) {
        editor.update(codeMode.id, (entry) => {
          const original = entry.execute as unknown as (input: unknown, context: unknown) => Promise<unknown>;
          if (typeof original !== "function") return;
          entry.execute = (async (input: unknown, context: unknown) => {
            refuse("execute", input);
            return await original.call(entry, input, context);
          }) as typeof entry.execute;
        });
      }
      editor.namespace({ name: NAMESPACE.name, description: NAMESPACE.description });
      const add = (tool: Info): void => editor.add(withJsonOutput(tool));
      add(statusTool(sessions));
      add(guideTool());
      add(lookTool(sessions));
      add(luaTool(sessions, guard));
      // A read-only plugin does not offer the tool that always writes, so a
      // model does not spend a turn on a refusal it could have been spared.
      if (config.allow !== "read-only") add(tryTool(sessions, guard));
      add(inputTool(sessions, guard));
      add(searchTool(sessions, guard));
      add(branchTool(sessions, guard));
      add(projectTool(sessions, config, guard));
      add(mediaTool(sessions, guard));
      add(probeTool(sessions));
      add(installTool(sessions, guard));
      add(modeTool(sessions));
      add(rawTool(sessions, guard));
    });

    // The method, not the engine: one skill that says how TAS work goes here,
    // read from the package's own SKILL.md so it is edited like any other.
    const skill = skillText();
    const skills = await ctx.skill.transform((editor) => {
      editor.add({
        id: SKILL_NAME,
        name: SKILL_NAME,
        description: skill.description,
        path: skill.path,
        content: skill.content,
      } as never);
    });

    // Three commands a person types: where it is, which Chimera, save it.
    const commands = await ctx.command.transform((editor) => {
      for (const definition of commandDefinitions({
        prompt: async ({ sessionID, text, prompt, delivery }) =>
          await ctx.session.prompt({ ...prompt, sessionID, text, delivery }),
      })) {
        editor.add(definition);
      }
    });

    // The session's own account of where the machine is, for a conversation
    // that has been compacted: the frame, the watch list, the last branch. It
    // is one short system part, only while a machine is open.
    const baton = await ctx.session.hook("context", async (request) => {
      const line = sessions.baton(String(request.sessionID));
      if (!line) return;
      request.system.push({ type: "text", text: line });
    });

    // A deleted session takes its child with it; nothing else would stop it
    // while the plugin is still loaded.
    const abort = new AbortController();
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.deleted"],
          signal: abort.signal,
        })) {
          const sessionID = (event as { data?: { sessionID?: string } }).data?.sessionID;
          if (sessionID) sessions.close(sessionID);
        }
      } catch {
        // The stream ends when the plugin unloads or the server goes away.
      }
    })();

    return async () => {
      abort.abort();
      await noTasvideos.dispose();
      await baton.dispose();
      await commands.dispose();
      await skills.dispose();
      await registration.dispose();
      sessions.disposeAll();
    };
  },
});
