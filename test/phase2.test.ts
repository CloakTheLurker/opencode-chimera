import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { Result, ToolContext } from "@opencode/plugin/promise/tool";

import { statusArguments } from "../src/tools/shared.ts";
import { branchTool } from "../src/tools/branch.ts";
import { ChimeraClient } from "../src/mcp/client.ts";
import { inputTool } from "../src/tools/input.ts";
import { installTool } from "../src/tools/install.ts";
import { mediaTool } from "../src/tools/media.ts";
import { probeTool } from "../src/tools/probe.ts";
import { projectTool } from "../src/tools/project.ts";
import { searchTool } from "../src/tools/search.ts";
import { makeGuard } from "../src/policy.ts";
import { Sessions } from "../src/session.ts";
import { tryTool } from "../src/tools/try.ts";

const server = path.join(import.meta.dirname, "fake-server.mjs");
const SESSION = "ses_phase2";
const guard = makeGuard("always");

/** A folder that looks like a real bundle: the binary and the cores folder. */
async function makeInstall(root: string, kind: "csx" | "base") {
  const program = kind === "csx" ? "dll" : "bin";
  const cores = kind === "csx" ? "Cores" : "cores";
  await mkdir(path.join(root, program), { recursive: true });
  await writeFile(path.join(root, program, "chimera-mcp.exe"), "");
  await mkdir(path.join(root, cores), { recursive: true });
  await writeFile(path.join(root, cores, "synth.chimeraCore"), "");
}

async function harness() {
  const base = await mkdtemp(path.join(tmpdir(), "chimera-phase2-"));
  const csxRoot = path.join(base, "chimera-csx-test");
  const baseRoot = path.join(base, "chimera-win-test");
  const games = path.join(base, "games");
  await makeInstall(csxRoot, "csx");
  await makeInstall(baseRoot, "base");
  await mkdir(games, { recursive: true });
  await writeFile(path.join(games, "gridWalker.chimeraProject"), "{}");

  const spawned: string[] = [];
  const sessions = new Sessions({
    projectDirectory: base,
    config: {
      mode: "headless",
      allow: "always",
      install: "csx",
      installs: [csxRoot, baseRoot],
      installScan: false,
      files: [games],
    },
    spawn: async (paths) => {
      const kind = paths.install?.kind ?? "csx";
      spawned.push(kind);
      return await ChimeraClient.start({
        binary: process.execPath,
        args: [server],
        environment: { FAKE_FLAVOR: kind === "base" ? "base" : "csx" },
        log: () => {},
        defaultTimeoutMs: 5_000,
      });
    },
  });
  return { sessions, base, games, csxRoot, baseRoot, spawned };
}

function context(): ToolContext {
  return { sessionID: SESSION } as unknown as ToolContext;
}

function textOf(result: Result): string {
  if (typeof result.content === "string") return result.content;
  return (result.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

async function opened(sessions: Sessions, games: string) {
  await projectTool(sessions, { mode: "headless", allow: "always", files: [games] }, guard).execute(
    { action: "open_project", path: path.join(games, "gridWalker.chimeraProject") },
    context(),
  );
}

test("a try presses, advances and answers what moved, with a branch", async () => {
  const { sessions, games } = await harness();
  try {
    await opened(sessions, games);
    const result = await tryTool(sessions, guard).execute(
      {
        press: [{ buttons: ["P1 A"], frame: 2, hold: 3 }],
        advance: { frames: 4 },
        watch: [{ name: "score", domain: "RAM", address: 0 }],
        branch: { note: "a press" },
        images: 1,
      },
      context(),
    );
    const output = result.output as {
      from: number;
      to: number;
      changes: { name: string; was: number; now: number }[];
      input: { changes: { frame: number; was: string; now: string }[] };
      picture: string[];
      branch: { number?: number; note?: string };
    };
    assert.equal(output.from, 0);
    assert.equal(output.to, 4);
    assert.equal(output.changes.length, 1);
    assert.equal(output.changes[0]!.name, "score");
    assert.ok(output.input.changes.some((change) => change.frame === 2), JSON.stringify(output.input.changes));
    assert.equal(output.picture.length, 1);
    assert.equal(output.branch?.number, 1);

    const listed = await branchTool(sessions, guard).execute({ action: "list" }, context());
    assert.match(textOf(listed), /1 \(current\)  frame 4  a press/);
  } finally {
    sessions.disposeAll();
  }
});

test("a try with nothing to do is refused before it touches the machine", async () => {
  const { sessions } = await harness();
  try {
    await assert.rejects(
      () => tryTool(sessions, guard).execute({ advance: undefined }, context()),
      /at least one of set, press or advance/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("a try can report where a value changed by playing until it does", async () => {
  const { sessions, games } = await harness();
  try {
    await opened(sessions, games);
    const result = await tryTool(sessions, guard).execute(
      {
        advance: { until: { op: "changed", property: "x", max_frames: 30 } },
        watch: [{ name: "x", property: "x" }],
      },
      context(),
    );
    const output = result.output as { to: number; changes: { name: string }[] };
    assert.ok(output.to > 0, "advance_until moved the machine");
    assert.equal(output.changes[0]?.name, "x");
  } finally {
    sessions.disposeAll();
  }
});

test("input reads, presses and shows the lines it changed", async () => {
  const { sessions, games } = await harness();
  try {
    await opened(sessions, games);
    const read = await inputTool(sessions, guard).execute({ action: "get", from: 0, count: 4 }, context());
    assert.match(textOf(read), /0 {2}\|\.\.\.\.\.\.\.\.\|/);

    const pressed = await inputTool(sessions, guard).execute(
      { action: "buttons", frame: 1, count: 2, buttons: { "P1 A": true } },
      context(),
    );
    const changes = (pressed.output as { changes: { frame: number }[] }).changes;
    assert.deepEqual(
      changes.map((change) => change.frame),
      [1, 2],
    );

    const inserted = await inputTool(sessions, guard).execute({ action: "insert", frame: 2, count: 3 }, context());
    assert.equal((inserted.output as { movie_length: number }).movie_length, 73);

    const deleted = await inputTool(sessions, guard).execute({ action: "delete", frame: 2, count: 3 }, context());
    assert.equal((deleted.output as { movie_length: number }).movie_length, 70);
  } finally {
    sessions.disposeAll();
  }
});

test("a search narrows in one call and reads what is left", async () => {
  const { sessions, games } = await harness();
  try {
    await opened(sessions, games);
    const started = await searchTool(sessions, guard).execute({ action: "start", domain: "RAM", size: 1 }, context());
    assert.match(textOf(started), /4096 candidates/);

    const filtered = await searchTool(sessions, guard).execute({ action: "filter", op: "equal", value: 3 }, context());
    assert.match(textOf(filtered), /2048 candidates/);

    const results = await searchTool(sessions, guard).execute({ action: "results", limit: 2 }, context());
    assert.match(textOf(results), /2048 candidates\n {2}49152: /);

    const undo = await searchTool(sessions, guard).execute({ action: "undo" }, context());
    assert.match(textOf(undo), /4096 candidates/);
  } finally {
    sessions.disposeAll();
  }
});

test("search steps run the rounds, in the engine when the build has them", async () => {
  const { sessions, games } = await harness();
  try {
    await opened(sessions, games);
    await searchTool(sessions, guard).execute({ action: "start", domain: "RAM", size: 1 }, context());
    const run = await searchTool(sessions, guard).execute(
      {
        action: "steps",
        steps: [
          { frame: 4, op: "equal", value: 1 },
          { frame: 8, op: "not_equal" },
        ],
      },
      context(),
    );
    // The CSX fake has no search_steps, so the rounds are made here; the
    // machine is left where the last step reached.
    assert.match(textOf(run), /1\. frame 4: 2048 candidates/);
    assert.match(textOf(run), /2\. frame 8: 1024 candidates/);
  } finally {
    sessions.disposeAll();
  }
});

test("project lists cores, opens inside the games folder, and refuses outside it", async () => {
  const { sessions, games } = await harness();
  try {
    const config = { mode: "headless" as const, allow: "always" as const, files: [games] };
    const cores = await projectTool(sessions, config, guard).execute({ action: "list_cores" }, context());
    assert.match(textOf(cores), /Synth: Synthetic Witness \(bin testrom\)/);

    await assert.rejects(
      () =>
        projectTool(sessions, config, guard).execute(
          { action: "open_project", path: path.join(games, "..", "elsewhere.chimeraProject") },
          context(),
        ),
      /outside the folders/,
    );

    const byAlias = await projectTool(
      sessions,
      { ...config, projects: { gridWalker: path.join(games, "gridWalker.chimeraProject") } },
      guard,
    ).execute({ action: "open_project", alias: "gridWalker" }, context());
    assert.match(textOf(byAlias), /opened gridWalker\.win \(Synth\), 70 frames/);
  } finally {
    sessions.disposeAll();
  }
});

test("two builds are found, and a session moves from the fork to base", async () => {
  const { sessions, spawned } = await harness();
  try {
    const listed = await installTool(sessions, guard).execute({ action: "list" }, context());
    const output = listed.output as {
      installs: { kind: string; label: string; current: boolean }[];
    };
    assert.deepEqual(
      output.installs.map((install) => `${install.kind}:${install.current}`),
      ["base:false", "csx:true"],
    );

    await opened(sessions, path.join(sessions.state(SESSION).paths.files[0]!));
    // An edit makes the movie unsaved, and a switch would drop it.
    await inputTool(sessions, guard).execute(
      { action: "buttons", frame: 1, count: 1, buttons: { "P1 A": true } },
      context(),
    );
    await assert.rejects(
      () => sessions.useInstall(SESSION, "base"),
      /unsaved changes/,
    );

    await projectTool(sessions, { mode: "headless", allow: "always" }, guard).execute({ action: "close" }, context());
    const moved = await installTool(sessions, guard).execute({ action: "use", install: "base" }, context());
    assert.match(textOf(moved), /now running base chimera-win-test/);
    assert.deepEqual(spawned, ["csx", "base"]);
  } finally {
    sessions.disposeAll();
  }
});

test("a probe is refused on the fork and runs on base", async () => {
  const { sessions, games } = await harness();
  try {
    await opened(sessions, games);
    await assert.rejects(
      () => probeTool(sessions).execute({ frames: 3 }, context()),
      /has no try_input/,
    );

    await projectTool(sessions, { mode: "headless", allow: "always" }, guard).execute({ action: "close" }, context());
    await sessions.useInstall(SESSION, "base");
    await projectTool(sessions, { mode: "headless", allow: "always", files: [games] }, guard).execute(
      { action: "open_project", path: path.join(games, "gridWalker.chimeraProject") },
      context(),
    );
    const probed = await probeTool(sessions).execute(
      { frames: 3, read: [{ name: "x", property: "x" }] },
      context(),
    );
    assert.match(textOf(probed), /without touching the movie; the machine is still on frame 0/);
    assert.match(textOf(probed), /x = 3/);
  } finally {
    sessions.disposeAll();
  }
});

test("base is asked for the buttons; the fork is not", async () => {
  const { sessions } = await harness();
  try {
    const { client } = await sessions.connect(SESSION);
    assert.deepEqual(statusArguments(client), {});
    await sessions.useInstall(SESSION, "base");
    const { client: baseClient } = await sessions.connect(SESSION);
    assert.deepEqual(statusArguments(baseClient), { controls: true });
  } finally {
    sessions.disposeAll();
  }
});

test("a filmstrip answers frames and paths in the shots folder", async () => {
  const { sessions, games } = await harness();
  try {
    await opened(sessions, games);
    const strip = await mediaTool(sessions, guard).execute({ every: 2, count: 3, first: 0 }, context());
    const output = strip.output as { folder: string; frames: number[] };
    assert.ok(output.folder.endsWith(path.join("shots", SESSION)));
    assert.deepEqual(output.frames, [0, 1, 2]);
    assert.match(textOf(strip), /frame 0 BLANK/);
  } finally {
    sessions.disposeAll();
  }
});
