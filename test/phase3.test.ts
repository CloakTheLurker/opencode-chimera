import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { ToolContext } from "@opencode/plugin/promise/tool";

import { ChimeraClient } from "../src/mcp/client.ts";
import { makeGuard, type AssertPermission } from "../src/policy.ts";
import { inputTool } from "../src/tools/input.ts";
import { lookTool } from "../src/tools/look.ts";
import { modeTool } from "../src/tools/mode.ts";
import { projectTool } from "../src/tools/project.ts";
import { Sessions } from "../src/session.ts";
import { tryTool } from "../src/tools/try.ts";

const server = path.join(import.meta.dirname, "fake-server.mjs");
const SESSION = "ses_phase3";

async function makeInstall(root: string, kind: "csx" | "base") {
  const program = kind === "csx" ? "dll" : "bin";
  const cores = kind === "csx" ? "Cores" : "cores";
  await mkdir(path.join(root, program), { recursive: true });
  await writeFile(path.join(root, program, "chimera-mcp.exe"), "");
  await mkdir(path.join(root, cores), { recursive: true });
}

interface HarnessOptions {
  allow?: "ask" | "always" | "read-only";
  idleMs?: number;
  mode?: "auto" | "window" | "headless";
}

async function harness(options: HarnessOptions = {}) {
  const base = await mkdtemp(path.join(tmpdir(), "chimera-phase3-"));
  const csxRoot = path.join(base, "chimera-csx-test");
  const games = path.join(base, "games");
  await makeInstall(csxRoot, "csx");
  await mkdir(games, { recursive: true });
  await writeFile(path.join(games, "gridWalker.chimeraProject"), "{}");

  const started: string[] = [];
  const sessions = new Sessions({
    projectDirectory: base,
    config: {
      mode: options.mode ?? "headless",
      allow: options.allow ?? "always",
      install: "csx",
      installs: [csxRoot],
      installScan: false,
      files: [games],
      idleMs: options.idleMs,
    },
    spawn: async (paths, mode) => {
      started.push(mode);
      return await ChimeraClient.start({
        binary: process.execPath,
        args: [server],
        environment: { FAKE_FLAVOR: "csx", FAKE_MODE: mode === "window" ? "window" : "headless" },
        log: () => {},
        defaultTimeoutMs: 5_000,
      });
    },
  });
  return { sessions, base, games, started };
}

function context(): ToolContext {
  return { sessionID: SESSION } as unknown as ToolContext;
}

function textOf(result: { content?: string | readonly { type: string; text?: string }[] }): string {
  if (typeof result.content === "string") return result.content;
  return (result.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text ?? "" : ""))
    .join("\n");
}

test("read-only refuses a change and names the option that allows it", async () => {
  const guard = makeGuard("read-only");
  await assert.rejects(
    () => guard.edit(SESSION, "chimera_try"),
    /read-only.*"allow" to "ask" or "always"/s,
  );
});

test("ask puts the call to the host's permission system, once, with what it needs", async () => {
  const calls: Record<string, unknown>[] = [];
  const assertPermission: AssertPermission = async (input) => {
    calls.push(input);
  };
  const guard = makeGuard("ask", assertPermission);
  await guard.edit(SESSION, "chimera_input", { action: "buttons", frame: 12 });
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.action, "chimera.edit");
  assert.deepEqual(call.resources, ["chimera_input"]);
  assert.deepEqual(call.save, ["chimera_input"]);
  assert.deepEqual(call.metadata, {
    plugin: "opencode-chimera",
    tool: "chimera_input",
    action: "buttons",
    frame: 12,
  });
});

test("always and the look list need no approval", async () => {
  let asked = 0;
  const guard = makeGuard("always", async () => {
    asked += 1;
  });
  await guard.edit(SESSION, "chimera_try");
  assert.equal(asked, 0);
  assert.equal(guard.looks("read_memory"), true);
  assert.equal(guard.looks("set_buttons"), false);
  assert.equal(guard.looks("try_input"), true);
});

test("a read-only session can still look, and cannot press", async () => {
  const { sessions, games } = await harness({ allow: "read-only" });
  const guard = makeGuard("read-only");
  try {
    // Opening a machine is itself an edit, so it is done with a permitting
    // guard; everything after it uses the read-only one.
    await projectTool(
      sessions,
      { mode: "headless", allow: "read-only", files: [games] },
      makeGuard("always"),
    ).execute(
      { action: "open_project", path: path.join(games, "gridWalker.chimeraProject") },
      context(),
    );
    const looked = await lookTool(sessions).execute({ images: 0 }, context());
    assert.match(textOf(looked), /frame 0 of 70/);

    const read = await inputTool(sessions, guard).execute({ action: "get", from: 0, count: 2 }, context());
    assert.match(textOf(read), /\|\.\.\.\.\.\.\.\.\|/);

    await assert.rejects(
      () => inputTool(sessions, guard).execute({ action: "buttons", frame: 0, buttons: { "P1 A": true } }, context()),
      /read-only/,
    );
    await assert.rejects(
      () => tryTool(sessions, guard).execute({ advance: { frames: 2 } }, context()),
      /read-only/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("ask asks once per call, and the write goes through when the host allows it", async () => {
  const { sessions, games } = await harness({ allow: "ask" });
  const asked: string[] = [];
  const guard = makeGuard("ask", async (input) => {
    asked.push(String((input.resources as string[])[0]));
  });
  try {
    await projectTool(sessions, { mode: "headless", allow: "ask", files: [games] }, guard).execute(
      { action: "open_project", path: path.join(games, "gridWalker.chimeraProject") },
      context(),
    );
    const pressed = await inputTool(sessions, guard).execute(
      { action: "buttons", frame: 1, count: 1, buttons: { "P1 A": true } },
      context(),
    );
    assert.match(textOf(pressed), /1 line\(s\) changed/);
    assert.deepEqual(asked, ["chimera_project", "chimera_input"]);
  } finally {
    sessions.disposeAll();
  }
});

test("the baton says where the machine is, and stays away with none open", async () => {
  const { sessions, games } = await harness();
  const guard = makeGuard("always");
  try {
    await sessions.connect(SESSION);
    await sessions.refresh(SESSION);
    assert.equal(sessions.baton(SESSION), undefined);

    await projectTool(sessions, { mode: "headless", allow: "always", files: [games] }, guard).execute(
      { action: "open_project", path: path.join(games, "gridWalker.chimeraProject") },
      context(),
    );
    const baton = sessions.baton(SESSION) ?? "";
    assert.match(baton, /Chimera: gridWalker\.win \(Synth\)/);
    assert.match(baton, /frame 0 of 70/);
    assert.match(baton, /build chimera fake-csx/);
    assert.match(baton, /pictures: .*shots/);
  } finally {
    sessions.disposeAll();
  }
});

test("mode moves a session from its own machine to a window, and back", async () => {
  const { sessions, started } = await harness();
  try {
    const toWindow = await modeTool(sessions).execute({ mode: "window" }, context());
    assert.match(textOf(toWindow), /mode window/);
    assert.match(textOf(toWindow), /not started: Tools > MCP Server/);
    assert.deepEqual(started, ["headless", "window"]);

    const back = await modeTool(sessions).execute({ mode: "headless" }, context());
    assert.match(textOf(back), /mode headless/);
    assert.match(textOf(back), /No project is open in Chimera/);
    assert.deepEqual(started, ["headless", "window", "headless"]);
  } finally {
    sessions.disposeAll();
  }
});

test("a switch to another mode is refused while input is unsaved", async () => {
  const { sessions, games } = await harness();
  const guard = makeGuard("always");
  try {
    await projectTool(sessions, { mode: "headless", allow: "always", files: [games] }, guard).execute(
      { action: "open_project", path: path.join(games, "gridWalker.chimeraProject") },
      context(),
    );
    await inputTool(sessions, guard).execute(
      { action: "buttons", frame: 2, count: 1, buttons: { "P1 A": true } },
      context(),
    );
    await assert.rejects(() => sessions.useMode(SESSION, "window"), /unsaved changes/);
  } finally {
    sessions.disposeAll();
  }
});

test("a child nobody uses stops on its own, and one with a machine stays", async () => {
  const { sessions, games } = await harness({ idleMs: 40 });
  const guard = makeGuard("always");
  try {
    await sessions.connect(SESSION);
    await sleep(120);
    assert.equal(sessions.state(SESSION).client, undefined, "the idle child was stopped");

    await projectTool(sessions, { mode: "headless", allow: "always", files: [games] }, guard).execute(
      { action: "open_project", path: path.join(games, "gridWalker.chimeraProject") },
      context(),
    );
    await sleep(120);
    assert.ok(sessions.state(SESSION).client, "a child with a machine open is kept");
  } finally {
    sessions.disposeAll();
  }
});

test("closing a session stops its child and forgets it", async () => {
  const { sessions } = await harness();
  try {
    await sessions.connect(SESSION);
    const client = sessions.state(SESSION).client;
    assert.ok(client);
    sessions.close(SESSION);
    assert.equal(client.isClosed, true);
    assert.equal(sessions.state(SESSION).client, undefined);
  } finally {
    sessions.disposeAll();
  }
});
