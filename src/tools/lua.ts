/**
 * `chimera_lua`: Chimera's own Lua, where the person can see it run.
 *
 * Lua runs in Chimera's Lua Console, which only the window has; the windowless
 * server lists no Lua tools at all. So every action here is gated on what this
 * server listed, and a headless session is told how to get a window rather than
 * handed a refusal from the engine.
 *
 * The console's lines are numbered, so a session reads each line once: the last
 * number asked for is kept with the session and passed as `since` next time.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import { hasTool, missingTools } from "../capabilities.ts";
import type { Guard } from "../policy.ts";
import type { Sessions } from "../session.ts";
import { ANY_OUTPUT, answer, clamp, showValue } from "./shared.ts";

type Action = "run" | "functions" | "console" | "scripts" | "start" | "stop";

interface LuaInput {
  action: Action;
  code?: string;
  frames?: number;
  seconds?: number;
  search?: string;
  library?: string;
  since?: number;
  limit?: number;
  path?: string;
}

const ENGINE_TOOL: Record<Action, string> = {
  run: "run_lua",
  functions: "lua_functions",
  console: "lua_console",
  scripts: "lua_scripts",
  start: "lua_script",
  stop: "lua_script",
};

/** The actions that change something, so the guard decides before they run. */
const CHANGES = new Set<Action>(["run", "start", "stop"]);

export function luaTool(sessions: Sessions, guard: Guard): Info {
  return {
    name: "lua",
    output: ANY_OUTPUT,
    description:
      "Chimera's Lua Console through its MCP tools: run a line of Lua and get what it returned and printed, " +
      "list the functions, read what the console printed, list the scripts, start or stop a script file. " +
      "Window only: Lua runs in Chimera's window, and a windowless machine has none. The person sees every " +
      "script in the console, and the movie's frames play for it with 'frames'.",
    input: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["run", "functions", "console", "scripts", "start", "stop"],
          description:
            "run: one line of Lua. functions: what Lua can call. console: what the console printed, from " +
            "where the last read stopped. scripts: the console's script list. start/stop: a .lua file.",
        },
        code: { type: "string", description: "Lua for action run, such as \"return emu.framecount()\"." },
        frames: {
          type: "integer",
          minimum: 1,
          maximum: 600,
          description:
            "Action run: let the code wait for frames, playing the movie up to this many frames for it. " +
            "Without it, a function that waits for a frame is refused.",
        },
        seconds: {
          type: "number",
          minimum: 1,
          maximum: 300,
          description: "Action run: how long the code may run. 10 when left out.",
        },
        search: { type: "string", description: "Action functions: only functions whose name or text holds these words." },
        library: { type: "string", description: "Action functions: such as emu, memory, joypad, movie, tastudio, gui." },
        since: {
          type: "integer",
          minimum: 0,
          description: "Action console: the first line wanted. Where the last read stopped when left out.",
        },
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "How many entries. 200 when left out." },
        path: { type: "string", description: "Action start or stop: the .lua file, inside the folders this server may use." },
      },
      required: ["action"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: {
        pinned: false,
        description: "Chimera: run or read Lua in the window's console; Lua needs the window.",
      },
    },
    async execute(rawInput, context) {
      const input = rawInput as LuaInput;
      const sessionID = String(context.sessionID);
      const action = input.action;
      const engineTool = ENGINE_TOOL[action];
      if (!engineTool) throw new Error(`chimera_lua has no action called "${String(action)}".`);

      // Measured: every Lua tool answers with no machine open (emu.framecount()
      // answered 0), so nothing here needs a project first. The window is enough.
      const { state, client } = await sessions.connect(sessionID);

      if (!hasTool(client, engineTool)) {
        const missing = missingTools(client, [engineTool]);
        throw new Error(
          missing.length > 0 && state.channel !== "window"
            ? "This session has no Lua: a windowless Chimera has no Lua Console, and its server lists no Lua " +
              'tools. Lua runs in the window: chimera_mode { "mode": "window" }, then start the server in ' +
              "Chimera with Tools > MCP Server... > Start."
            : `${state.build ?? "This Chimera"} lists no ${engineTool}, so it has no Lua to offer.`,
        );
      }

      if (CHANGES.has(action)) {
        await guard.edit(sessionID, "chimera_lua", {
          engine: engineTool,
          action: `lua_${action}`,
          ...(input.path ? { path: input.path } : {}),
          ...(input.frames ? { frames: input.frames } : {}),
        });
      }

      if (action === "run") {
        if (typeof input.code !== "string" || input.code.trim() === "") {
          throw new Error('chimera_lua run needs code, such as { "action": "run", "code": "return emu.framecount()" }.');
        }
        const asked: Record<string, unknown> = { code: input.code };
        if (input.frames !== undefined) asked.frames = clamp(input.frames, 1, 600, 1);
        if (input.seconds !== undefined) asked.seconds = clamp(input.seconds, 1, 300, 10);
        const result = await client.call(engineTool, asked, { timeoutMs: 300_000 });
        // The engine's shape, measured: { results: [what it returned...], output:
        // "what the console printed, with the line it ran" }.
        const factsOut = (result.json && typeof result.json === "object" ? result.json : {}) as Record<string, unknown>;
        const results = Array.isArray(factsOut.results) ? (factsOut.results as unknown[]) : [];
        const consoleText = typeof factsOut.output === "string" ? factsOut.output.trimEnd() : "";
        const lines = [
          `ran ${input.frames ? `with up to ${clamp(input.frames, 1, 600, 1)} frames played for it` : "as the console's input line"}` +
            `; the person can see it in the Lua Console`,
          results.length > 0
            ? `returned ${results.length === 1 ? showValue(results[0]) : results.map((value) => showValue(value)).join(", ")}`
            : undefined,
          consoleText ? `console:\n${consoleText.split("\n").map((line) => `  ${line}`).join("\n")}` : undefined,
          results.length === 0 && !consoleText ? result.text : undefined,
        ].filter((line): line is string => Boolean(line));
        return {
          output: { results, output: consoleText, text: result.text, console_next: state.luaCursor },
          content: answer(lines.join("\n")),
        };
      }

      if (action === "functions") {
        const asked: Record<string, unknown> = {};
        if (input.search) asked.search = input.search;
        if (input.library) asked.library = input.library;
        if (input.limit !== undefined) asked.limit = clamp(input.limit, 1, 1000, 200);
        const result = await client.call(engineTool, asked);
        return { output: result.json ?? { text: result.text }, content: answer(result.text) };
      }

      if (action === "console") {
        const since = input.since !== undefined ? clamp(input.since, 0, Number.MAX_SAFE_INTEGER, 0) : state.luaCursor;
        const asked: Record<string, unknown> = {};
        if (since !== undefined) asked.since = since;
        if (input.limit !== undefined) asked.limit = clamp(input.limit, 1, 1000, 200);
        const result = await client.call(engineTool, asked);
        const factsOut = (result.json && typeof result.json === "object" ? result.json : {}) as Record<string, unknown>;
        if (typeof factsOut.next === "number") state.luaCursor = factsOut.next;
        const empty = Array.isArray(factsOut.lines) && factsOut.lines.length === 0;
        return {
          output: { ...factsOut, since: since ?? null },
          content: answer(empty ? `The console printed nothing new${since !== undefined ? ` from line ${since}` : ""}.` : result.text),
        };
      }

      if (action === "scripts") {
        const result = await client.call(engineTool, {});
        return { output: result.json ?? { text: result.text }, content: answer(result.text) };
      }

      // start and stop
      if (typeof input.path !== "string" || input.path.trim() === "") {
        throw new Error(
          `chimera_lua ${action} needs a path to a .lua file, such as ` +
            `{ "action": "${action}", "path": "<folder>/walk.lua" }.`,
        );
      }
      // A script file is the window's to reach: the windowless server, the only
      // one with folder limits, has no Lua at all. The path goes as given.
      const file = input.path;
      const asked = action === "stop" ? { path: file, stop: true } : { path: file };
      const result = await client.call(engineTool, asked);
      const factsOut = (result.json && typeof result.json === "object" ? result.json : {}) as Record<string, unknown>;
      return {
        output: { ...factsOut, path: file, action },
        content: answer(result.text),
      };
    },
  };
}
