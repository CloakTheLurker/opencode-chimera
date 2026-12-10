/**
 * Phase 4: the Lua tool, the skill, the commands, and the names the host gives
 * the tools.
 *
 * Lua is window-only in Chimera, so the fake server lists Lua tools in
 * FAKE_MODE=window and not without it, exactly as the real builds do.
 */

import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { ToolContext } from "@opencode/plugin/promise/tool";
import type { Tool } from "@opencode/schema/tool";

import { commandDefinitions } from "../src/commands.ts";
import { ChimeraClient } from "../src/mcp/client.ts";
import type { ResolvedPaths } from "../src/paths.ts";
import { makeGuard } from "../src/policy.ts";
import type { Mode } from "../src/session.ts";
import { Sessions } from "../src/session.ts";
import { skillText, SKILL_NAME } from "../src/skill.ts";
import { inputTool } from "../src/tools/input.ts";
import { lookTool } from "../src/tools/look.ts";
import { statusTool } from "../src/tools/status.ts";
import { luaTool } from "../src/tools/lua.ts";
import { projectTool } from "../src/tools/project.ts";
import { tryTool } from "../src/tools/try.ts";
import type { Result } from "@opencode/plugin/promise/tool";

const server = path.join(import.meta.dirname, "fake-server.mjs");
const SESSION = "ses_phase4";

async function harness(mode: Exclude<Mode, "auto">) {
  const artifacts = await mkdtemp(path.join(tmpdir(), "chimera-phase4-"));
  const paths: ResolvedPaths = {
    binary: process.execPath,
    cores: artifacts,
    artifacts,
    work: path.join(artifacts, "work"),
    shots: path.join(artifacts, "shots"),
    installs: [],
    files: [],
  };
  const asked: { action: string; resources: string[]; save?: string[] }[] = [];
  const sessions = new Sessions({
    projectDirectory: artifacts,
    paths,
    config: { mode, allow: "ask" },
    spawn: async () =>
      await ChimeraClient.start({
        binary: process.execPath,
        args: [server],
        environment: { FAKE_MODE: mode },
        log: () => {},
        defaultTimeoutMs: 5_000,
      }),
  });
  const guard = makeGuard("ask", async (input) => {
    asked.push(input as { action: string; resources: string[] });
  });
  return { artifacts, sessions, guard, asked };
}

function context(): ToolContext {
  return { sessionID: SESSION } as unknown as ToolContext;
}

function contents(result: Result): string {
  if (typeof result.content === "string") return result.content;
  return (result.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

async function opened(sessions: Sessions): Promise<void> {
  const { client } = await sessions.connect(SESSION);
  await client.call("open_project", { path: `${sessions.state(SESSION).paths.work}/gridWalker.win.chimeraProject` });
  await sessions.refresh(SESSION);
}

test("lua run in a window returns what the line returned, and asks once as run_lua", async () => {
  const { sessions, guard, asked } = await harness("window");
  try {
    await opened(sessions);
    const result = await luaTool(sessions, guard).execute(
      { action: "run", code: "return 1 + 1" },
      context(),
    );
    const output = result.output as { results: number[]; output: string };
    assert.deepEqual(output.results, [2]);
    assert.match(output.output, /return 1 \+ 1/);
    assert.match(contents(result), /returned 2/);
    assert.match(contents(result), /console:/);
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.action, "chimera.edit");
    assert.deepEqual(asked[0]!.resources, ["chimera_lua"]);
    assert.deepEqual(asked[0]!.save, ["chimera_lua"]);
  } finally {
    sessions.disposeAll();
  }
});

test("lua in a windowless session says Lua needs the window, and names the switch", async () => {
  const { sessions, guard } = await harness("headless");
  try {
    await opened(sessions);
    await assert.rejects(
      luaTool(sessions, guard).execute({ action: "run", code: "return 1" }, context()),
      /windowless Chimera has no Lua Console[\s\S]*chimera_mode/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("the console is read once: the next call asks from where the last one stopped", async () => {
  const { sessions, guard } = await harness("window");
  try {
    await opened(sessions);
    const tool = luaTool(sessions, guard);
    const first = await tool.execute({ action: "console" }, context());
    const firstOut = first.output as { lines: string[]; next: number; since: number | null };
    assert.equal(firstOut.since, null);
    assert.deepEqual(firstOut.lines, ["emu.framecount() -> 0", "hello from a script"]);
    assert.equal(firstOut.next, 2);

    const second = await tool.execute({ action: "console" }, context());
    const secondOut = second.output as { lines: string[]; since: number | null };
    assert.equal(secondOut.since, 2);
    assert.deepEqual(secondOut.lines, []);
    assert.match(contents(second), /printed nothing new from line 2/);
  } finally {
    sessions.disposeAll();
  }
});

test("a script file starts, shows in the list, and stops; each start or stop is one ask", async () => {
  const { sessions, guard, asked } = await harness("window");
  try {
    await opened(sessions);
    const tool = luaTool(sessions, guard);
    const file = "C:/Users/admin/Documents/TAS/walk.lua";
    const result = await tool.execute({ action: "start", path: file }, context());
    assert.equal((result.output as { running: boolean }).running, true);
    assert.match(contents(result), /started/);

    const listed = await tool.execute({ action: "scripts" }, context());
    assert.deepEqual((listed.output as { scripts: { path: string }[] }).scripts, [{ path: file, running: true }]);

    const stopped = await tool.execute({ action: "stop", path: file }, context());
    assert.equal((stopped.output as { running: boolean }).running, false);
    assert.equal(asked.length, 2);
    assert.deepEqual(asked.map((entry) => entry.resources[0]), ["chimera_lua", "chimera_lua"]);
  } finally {
    sessions.disposeAll();
  }
});

test("a script that fails to start answers with the engine's line", async () => {
  const { sessions, guard } = await harness("window");
  try {
    await opened(sessions);
    await assert.rejects(
      luaTool(sessions, guard).execute({ action: "start", path: "C:/TAS/bad.lua" }, context()),
      /bad\.lua:3: attempt to index a nil value/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("the Lua layer of a picture is the window's, and headless refuses it in the engine's words", async () => {
  const { sessions, guard } = await harness("headless");
  try {
    await opened(sessions);
    await assert.rejects(
      lookTool(sessions).execute({ layers: "with_lua", images: 1 }, context()),
      /needs the window/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("look with the Lua layer asks a window for it", async () => {
  const { sessions } = await harness("window");
  try {
    await opened(sessions);
    const result = await lookTool(sessions).execute({ layers: "with_lua", images: 1 }, context());
    const output = result.output as { picture: { path?: string; blank?: boolean } };
    assert.ok(output.picture.path, "a picture file was written");
    assert.equal(output.picture.blank, true);
  } finally {
    sessions.disposeAll();
  }
});

test("the skill is Chimera's method, with the frontmatter kept for the file", () => {
  const skill = skillText();
  assert.equal(skill.name, SKILL_NAME);
  assert.match(skill.description, /TAS work in Chimera/);
  assert.ok(statSync(skill.path).isFile(), `the skill file exists: ${skill.path}`);
  assert.ok(skill.content.startsWith("# Working on a TAS in Chimera"), "the body, not the frontmatter");
  assert.ok(!skill.content.includes("name: chimera-tas"), "no frontmatter in what the model reads");
  assert.match(skill.content, /try_input/);
  assert.match(skill.content, /windowless/);
});

test("the commands hand the session a prompt in the host's shape", async () => {
  const delivered: { sessionID: string; text: string; prompt: unknown }[] = [];
  const definitions = commandDefinitions({
    prompt: async (input) => {
      delivered.push({ sessionID: input.sessionID, text: input.text, prompt: input.prompt });
      return {};
    },
  });
  assert.deepEqual(
    definitions.map((entry) => entry.name),
    ["chimera-status", "chimera-mode", "chimera-save"],
  );

  const prompt = { text: "headless", parts: [] } as never;
  const delivery = "queue" as never;
  for (const definition of definitions) {
    await definition.execute({ sessionID: SESSION as never, prompt, delivery });
  }
  assert.equal(delivered.length, 3);
  assert.equal(delivered[0]!.text.includes("chimera_status"), true);
  assert.equal(delivered[1]!.text.includes('chimera_mode { "mode": "headless" }'), true);
  assert.equal(delivered[2]!.text.includes("chimera_project"), true);
  assert.equal(delivered[1]!.prompt, prompt, "the host's prompt object is passed through");
  assert.equal(delivered[1]!.sessionID, SESSION);

  const asked = commandDefinitions({
    prompt: async (input) => {
      delivered.push({ sessionID: input.sessionID, text: input.text, prompt: input.prompt });
      return {};
    },
  }).find((entry) => entry.name === "chimera-mode")!;
  await asked.execute({ sessionID: SESSION as never, prompt: { text: "", parts: [] } as never, delivery });
  assert.match(delivered.at(-1)!.text, /\/chimera-mode followed by auto, window or headless/);
});

test("the entry gives every tool one namespace and a name that does not repeat it", async () => {
  const plugin = (await import("../src/index.ts")).default;
  let namespace: string | undefined;

  const registered: { name: string; namespace?: string }[] = [];
  let hookName: string | undefined;
  let hookCallback: ((call: { tool: string; input: unknown }) => void) | undefined;
  const editors = {
    tools: [] as { name: string }[],
    skills: [] as { id: string; name: string; content: string }[],
    commands: [] as { name: string }[],
  };
  // This host runs every tool inside Code Mode's execute, so the entry wraps
  // that tool; the test drives the wrapper the way the host would.
  const codeMode = {
    id: "execute",
    name: "execute",
    execute: async (input: { code?: string }) => ({ ran: input.code }),
  };
  const ctx = {
    options: { mode: "headless", allow: "always", installs: [path.join(tmpdir(), "no-such-chimera")], installScan: false },
    location: { directory: await mkdtemp(path.join(tmpdir(), "chimera-entry-")) },
    permission: { assert: async () => {} },
    tool: {
      hook: async (name: string, callback: (call: { tool: string; input: unknown }) => void) => {
        hookName = name;
        hookCallback = callback;
        return { dispose: async () => {} };
      },
      transform: async (fn: (editor: unknown) => void) => {
        const editor = {
          list: () => [codeMode],
          get: (id: string) => (id === codeMode.id ? codeMode : undefined),
          namespace: (given: { name: string }) => {
            namespace = given.name;
          },
          add: (tool: { name: string }) => {
            registered.push({ name: tool.name, namespace });
            editors.tools.push({ name: tool.name });
          },
          update: (id: string, change: (tool: { execute: unknown }) => void) => {
            if (id === codeMode.id) change(codeMode);
          },
          remove: () => {},
        };
        fn(editor);
        return { dispose: async () => {} };
      },
    },
    skill: {
      transform: async (fn: (editor: unknown) => void) => {
        fn({
          list: () => [],
          get: () => undefined,
          add: (skill: { id: string; name: string; content: string }) => editors.skills.push(skill),
          update: () => {},
          remove: () => {},
        });
        return { dispose: async () => {} };
      },
    },
    command: {
      transform: async (fn: (editor: unknown) => void) => {
        fn({ add: (definition: { name: string }) => editors.commands.push(definition) });
        return { dispose: async () => {} };
      },
    },
    session: {
      hook: async () => ({ dispose: async () => {} }),
      prompt: async () => ({}),
    },
    event: { subscribe: async function* () { yield* []; } },
  };

  const cleanup = await plugin.setup(ctx as never);
  try {
    assert.equal(namespace, "chimera");
    assert.equal(registered.length, 14, registered.map((entry) => entry.name).join(", "));
    const exposed = registered.map((entry) => `${entry.namespace!.replaceAll(".", "_")}_${entry.name}`);
    assert.ok(exposed.includes("chimera_status"));
    assert.ok(exposed.includes("chimera_lua"));
    assert.ok(exposed.includes("chimera_guide"));
    assert.ok(!exposed.some((name) => name.includes("chimera_chimera")), exposed.join(", "));
    assert.deepEqual(editors.skills.map((skill) => skill.id), ["chimera-tas"]);
    assert.deepEqual(editors.commands.map((entry) => entry.name), [
      "chimera-status",
      "chimera-mode",
      "chimera-save",
    ]);
    // The owner's rule, on the entry: a call that names TASVideos.org stops
    // before it runs, and an ordinary call is left alone.
    assert.equal(hookName, "execute.before");
    assert.throws(
      () => hookCallback?.({ tool: "webfetch", input: { url: "https://tasvideos.org/1M" } }),
      /TASVideos\.org is off limits[\s\S]*webfetch was not run/,
    );
    assert.doesNotThrow(() => hookCallback?.({ tool: "read", input: { filePath: "C:/work/notes.txt" } }));
    // The same rule at the tool layer, which is the path this host uses even
    // when execute.before does not fire.
    await assert.rejects(
      () => (codeMode.execute as (input: unknown, context: unknown) => Promise<unknown>)({
        code: 'const u = "https://tasvideos.org/1M"; return u;',
      }, {}),
      /TASVideos\.org is off limits[\s\S]*execute was not run/,
    );
    assert.deepEqual(
      await (codeMode.execute as (input: unknown, context: unknown) => Promise<unknown>)({ code: "return 1 + 1" }, {}),
      { ran: "return 1 + 1" },
    );
  } finally {
    await cleanup?.();
  }
});

test("a window is told to open its own project, before the call is wasted", async () => {
  const { sessions, guard } = await harness("window");
  try {
    await assert.rejects(
      projectTool(sessions, { mode: "window", allow: "ask" }, guard).execute(
        { action: "open_project", path: "C:/games/one.chimeraProject" },
        context(),
      ),
      /A window opens its own projects[\s\S]*"create"[\s\S]*headless/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("a window closes its project with close_tastudio, as the window's list says", async () => {
  const { sessions, guard } = await harness("window");
  try {
    await opened(sessions);
    const result = await projectTool(sessions, { mode: "window", allow: "ask" }, guard).execute(
      { action: "close", discard_unsaved: true },
      context(),
    );
    assert.equal((result.output as { closed: boolean }).closed, true);
    const status = (await statusTool(sessions).execute({}, context())).output;
    assert.equal(status.machine_open, false);
  } finally {
    sessions.disposeAll();
  }
});

test("the guide carries the method as a tool result, for a model that cannot load a skill", async () => {
  const { guideTool } = await import("../src/tools/guide.ts");
  const result = await guideTool().execute({}, context());
  const body = contents(result);
  assert.ok(body.startsWith("# Working on a TAS in Chimera"), "the body, not a summary");
  assert.match(body, /lag/);
  assert.match(body, /windowless/);
  const output = result.output as { path: string; text: string };
  assert.equal(output.text, body);
  assert.ok(statSync(output.path).isFile(), "the file it came from");
  assert.equal(guideTool().name, "guide", "exposed as chimera_guide, not chimera_chimera_guide");
});

test("a range is labelled with the lines the movie has, not the lines asked for", async () => {
  const { sessions, guard } = await harness("window");
  try {
    await opened(sessions);
    const result = await inputTool(sessions, guard).execute({ action: "get", from: 66, count: 10 }, context());
    assert.match(contents(result), /input 66\.\.69/, "the witness movie ends at 70");
    assert.equal((result.output as { count: number }).count, 4);
  } finally {
    sessions.disposeAll();
  }
});

test("a write at the movie's end adds frames, as a hand edit does", async () => {
  const { sessions, guard } = await harness("window");
  try {
    await opened(sessions);
    const length = (await statusTool(sessions).execute({}, context())).output.movie_length as number;
    const result = await inputTool(sessions, guard).execute(
      { action: "buttons", frame: length, count: 4, buttons: { "P1 B": true } },
      context(),
    );
    assert.equal((result.output as { movie_length: number }).movie_length, length + 4);
    assert.ok(
      (result.output as { changes: { frame: number }[] }).changes.some((change) => change.frame === length),
      "the first added frame is reported as changed",
    );
  } finally {
    sessions.disposeAll();
  }
});

test("a window held by another agent says who holds it, not 'press Start'", async () => {
  const artifacts = await mkdtemp(path.join(tmpdir(), "chimera-busy-"));
  const paths: ResolvedPaths = {
    binary: process.execPath,
    cores: artifacts,
    artifacts,
    work: path.join(artifacts, "work"),
    shots: path.join(artifacts, "shots"),
    installs: [],
    files: [],
  };
  const sessions = new Sessions({
    projectDirectory: artifacts,
    paths,
    config: { mode: "window", allow: "always" },
    spawn: async () =>
      await ChimeraClient.start({
        binary: process.execPath,
        args: [server],
        environment: { FAKE_MODE: "window-busy" },
        log: () => {},
        defaultTimeoutMs: 5_000,
      }),
  });
  try {
    const result = await statusTool(sessions).execute({}, context());
    assert.match(contents(result), /Another agent is connected to this Chimera window/);
    assert.match(contents(result), /takes one at a time/);
  } finally {
    sessions.disposeAll();
  }
});

test("auto leaves a busy window alone and takes a machine of its own", async () => {
  const artifacts = await mkdtemp(path.join(tmpdir(), "chimera-busy-auto-"));
  const paths: ResolvedPaths = {
    binary: process.execPath,
    cores: artifacts,
    artifacts,
    work: path.join(artifacts, "work"),
    shots: path.join(artifacts, "shots"),
    installs: [],
    files: [],
  };
  let spawns = 0;
  const sessions = new Sessions({
    projectDirectory: artifacts,
    paths,
    config: { mode: "auto", allow: "always" },
    spawn: async () => {
      spawns += 1;
      return await ChimeraClient.start({
        binary: process.execPath,
        args: [server],
        // The first child is the window, which another agent holds; after that
        // the plugin should take a windowless server instead.
        environment: { FAKE_MODE: spawns === 1 ? "window-busy" : "headless" },
        log: () => {},
        defaultTimeoutMs: 5_000,
      });
    },
  });
  try {
    const result = await statusTool(sessions).execute({}, context());
    const output = result.output as { channel: string; machine_open: boolean };
    assert.equal(output.channel, "headless");
    assert.equal(output.machine_open, false);
    assert.equal(spawns, 2, "one window attempt, then a headless child");
  } finally {
    sessions.disposeAll();
  }
});

test("create on a windowless machine sends the model to open_game, before a wasted call", async () => {
  const { sessions, guard } = await harness("headless");
  try {
    await assert.rejects(
      projectTool(sessions, { mode: "headless", allow: "ask" }, guard).execute(
        { action: "create", core: "Synth" },
        context(),
      ),
      /windowless machine makes a project with open_game[\s\S]*New Project window/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("open_game puts a game's file in the slot describe_core declares", async () => {
  const { artifacts, sessions, guard } = await harness("headless");
  try {
    const game = path.join(artifacts, "witness.testrom");
    await writeFile(game, "a test game");
    // Measured on 1.0.0 and 1.7.0: open_game has no game argument at all. A
    // plain file reaches the engine only inside the slot map, so the fake
    // refuses an empty map exactly as the builds do.
    const result = await projectTool(sessions, { mode: "headless", allow: "ask" }, guard).execute(
      { action: "open_game", core: "Synth", game },
      context(),
    );
    assert.match(contents(result), /opened fake-game \(Synth\)/);
  } finally {
    sessions.disposeAll();
  }
});

test("open_game names the slots when the file's kind is none of them", async () => {
  const { artifacts, sessions, guard } = await harness("headless");
  try {
    const game = path.join(artifacts, "witness.txt");
    await writeFile(game, "a text file");
    await assert.rejects(
      projectTool(sessions, { mode: "headless", allow: "ask" }, guard).execute(
        { action: "open_game", core: "Synth", game },
        context(),
      ),
      /witness\.txt is not a kind of file Synth takes[\s\S]*rom \(bin, testrom\)/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("try says how to grow an empty movie, before the engine's terse refusal", async () => {
  const { artifacts, sessions, guard } = await harness("headless");
  try {
    const game = path.join(artifacts, "witness.testrom");
    await writeFile(game, "a test game");
    await projectTool(sessions, { mode: "headless", allow: "ask" }, guard).execute(
      { action: "open_game", core: "Synth", game },
      context(),
    );
    // Measured on 1.0.0 and 1.7.0: a game opens with no frames, and pressing
    // answers "'frame' must be between 0 and the movie's length".
    await assert.rejects(
      tryTool(sessions, guard).execute(
        { press: [{ frame: 0, buttons: ["P1 A"], hold: 4 }], advance: { frames: 16 } },
        context(),
      ),
      /The movie has no frames and this experiment needs 16. Pass extend: true/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("extend grows an empty movie, and the press lands in it", async () => {
  const { artifacts, sessions, guard } = await harness("headless");
  try {
    const game = path.join(artifacts, "witness.testrom");
    await writeFile(game, "a test game");
    await projectTool(sessions, { mode: "headless", allow: "ask" }, guard).execute(
      { action: "open_game", core: "Synth", game },
      context(),
    );
    const result = await tryTool(sessions, guard).execute(
      { extend: true, press: [{ frame: 0, buttons: ["P1 A"], hold: 4 }], advance: { frames: 16 } },
      context(),
    );
    assert.match(contents(result), /tried from frame 0 to 15 of 16; 4 input lines changed/);
  } finally {
    sessions.disposeAll();
  }
});

test("open_game passes files by slot straight through", async () => {
  const { artifacts, sessions, guard } = await harness("headless");
  try {
    const game = path.join(artifacts, "witness.testrom");
    await writeFile(game, "a test game");
    const result = await projectTool(sessions, { mode: "headless", allow: "ask" }, guard).execute(
      { action: "open_game", core: "Synth", files: { rom: [game] } },
      context(),
    );
    assert.match(contents(result), /opened fake-game/);
  } finally {
    sessions.disposeAll();
  }
});

test("a slot that takes many files is not read as one that takes none", async () => {
  const { artifacts, sessions, guard } = await harness("headless");
  try {
    const disk = path.join(artifacts, "adventure.dsk");
    await writeFile(disk, "a disk");
    // Measured on AppleWin: floppy1 declares `max: -1`, as many disks as you
    // like; a plugin that read that as no room refused the open.
    const result = await projectTool(sessions, { mode: "headless", allow: "ask" }, guard).execute(
      { action: "open_game", core: "AppleWin", game: disk },
      context(),
    );
    assert.match(contents(result), /opened fake-game \(AppleWin\)/);
  } finally {
    sessions.disposeAll();
  }
});

test("a core whose slots are all optional opens with no files", async () => {
  const { sessions, guard } = await harness("headless");
  try {
    // Measured on sonic3air: the engine takes an empty slot map and then says
    // what it is missing; the plugin refused it as if no game had been named.
    const result = await projectTool(sessions, { mode: "headless", allow: "ask" }, guard).execute(
      { action: "open_game", core: "sonic3air", files: {} },
      context(),
    );
    assert.match(contents(result), /opened fake-game \(sonic3air\)/);
  } finally {
    sessions.disposeAll();
  }
});

test("switching builds keeps a headless session headless", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "chimera-installs-"));
  const one = path.join(root, "chimera-csx-1.6.1");
  const two = path.join(root, "chimera-csx");
  for (const [folder, bundle] of [
    [one, "dll"],
    [two, path.join("build", "dll")],
  ] as const) {
    await mkdir(path.join(folder, bundle), { recursive: true });
    await mkdir(path.join(folder, folder === one ? "Cores" : path.join("build", "Cores")), { recursive: true });
    await writeFile(path.join(folder, bundle, "chimera-mcp.exe"), "");
  }
  const modes: string[] = [];
  const sessions = new Sessions({
    projectDirectory: root,
    config: {
      mode: "headless",
      allow: "always",
      install: "chimera-csx-1.6.1",
      installs: [one, two],
      installScan: false,
      files: [],
    },
    spawn: async (_paths, mode) => {
      modes.push(mode);
      return await ChimeraClient.start({
        binary: process.execPath,
        args: [server],
        environment: { FAKE_MODE: "headless" },
        log: () => {},
        defaultTimeoutMs: 5_000,
      });
    },
  });
  try {
    await sessions.useMode(SESSION, "headless");
    await sessions.useInstall(SESSION, "chimera-csx");
    const { state } = await sessions.refresh(SESSION);
    assert.equal(state.mode, "headless");
    assert.equal(state.channel, "headless");
    assert.ok(modes.every((mode) => mode === "headless"), modes.join(", "));
  } finally {
    sessions.disposeAll();
  }
});
