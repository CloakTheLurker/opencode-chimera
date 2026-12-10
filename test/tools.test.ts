import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { Result, ToolContext } from "@opencode/plugin/promise/tool";
import type { Tool } from "@opencode/schema/tool";

import { ChimeraClient } from "../src/mcp/client.ts";
import type { ResolvedPaths } from "../src/paths.ts";
import { makeGuard } from "../src/policy.ts";
import { Sessions } from "../src/session.ts";
import { lookTool } from "../src/tools/look.ts";
import { rawTool } from "../src/tools/raw.ts";
import { statusTool } from "../src/tools/status.ts";

const server = path.join(import.meta.dirname, "fake-server.mjs");
const SESSION = "ses_test";
const guard = makeGuard("always");

async function harness() {
  const artifacts = await mkdtemp(path.join(tmpdir(), "chimera-tool-test-"));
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
    config: { mode: "headless", allow: "always" },
    spawn: async () =>
      await ChimeraClient.start({
        binary: process.execPath,
        args: [server],
        log: () => {},
        defaultTimeoutMs: 5_000,
      }),
  });
  return { artifacts, sessions };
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

function files(result: Result): { uri: string; mime: string }[] {
  if (!result.content || typeof result.content === "string") return [];
  return result.content
    .filter((part) => part.type === "file")
    .map((part) => (part.type === "file" ? { uri: part.uri, mime: part.mime } : { uri: "", mime: "" }));
}

test("status with no machine says so, and which call opens one", async () => {
  const { sessions } = await harness();
  try {
    const result = await statusTool(sessions).execute({}, context());
    const output = result.output as { machine_open: boolean; next: string };
    assert.equal(output.machine_open, false);
    assert.match(output.next, /list_cores/);
    assert.match(contents(result), /No project is open/);
  } finally {
    sessions.disposeAll();
  }
});

test("raw opens the machine, and status then reports the frame and the branches", async () => {
  const { sessions } = await harness();
  try {
    const raw = await rawTool(sessions, guard).execute(
      { tool: "open_project", arguments: { path: "C:/games/gridWalker.win.chimeraProject" } },
      context(),
    );
    assert.equal((raw.output as { isLook: boolean }).isLook, false);

    const result = await statusTool(sessions).execute({}, context());
    const output = result.output as {
      machine_open: boolean;
      frame: number;
      movie_length: number;
      branches: number;
    };
    assert.equal(output.machine_open, true);
    assert.equal(output.frame, 0);
    assert.equal(output.movie_length, 70);
    assert.equal(output.branches, 0);
    assert.match(contents(result), /frame 0 of 70, paused, changes allowed/);
  } finally {
    sessions.disposeAll();
  }
});

test("a look writes one picture to a file and never puts base64 in the answer", async () => {
  const { sessions, artifacts } = await harness();
  try {
    await rawTool(sessions, guard).execute(
      { tool: "open_project", arguments: { path: "C:/games/gridWalker.win.chimeraProject" } },
      context(),
    );
    const result = await lookTool(sessions).execute({ before: 2, after: 2 }, context());
    const output = result.output as {
      frame: number;
      input: { from: number; count: number; text: string; key: string[] };
      picture: { path: string; blank: boolean };
    };
    assert.equal(output.frame, 0);
    assert.equal(output.input.from, 0);
    assert.equal(output.input.count, 3);
    assert.match(output.input.text, /0 {2}\|\.\.\.\.\.\.\.\.\|/);
    assert.equal(output.picture.blank, true);

    const shotFile = output.picture.path;
    assert.ok(shotFile.startsWith(path.join(artifacts, "shots")));
    const info = await stat(shotFile);
    assert.ok(info.size > 40, `the picture is ${info.size} bytes`);
    const bytes = await readFile(shotFile);
    assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

    const attachments = files(result);
    assert.equal(attachments.length, 1);
    assert.match(attachments[0]!.uri, /^file:\/\//);
    assert.equal(attachments[0]!.mime, "image/png");

    const text = contents(result);
    assert.ok(!text.includes("iVBORw0KGgo"), "the base64 must not reach the model");
    assert.match(text, /picture 128x120, BLANK/);
  } finally {
    sessions.disposeAll();
  }
});

test("a look can skip the picture, which costs nothing", async () => {
  const { sessions } = await harness();
  try {
    await rawTool(sessions, guard).execute(
      { tool: "open_project", arguments: { path: "C:/games/gridWalker.win.chimeraProject" } },
      context(),
    );
    const result = await lookTool(sessions).execute({ images: 0 }, context());
    assert.match(contents(result), /no picture \(images: 0\)/);
    assert.equal(files(result).length, 0);
  } finally {
    sessions.disposeAll();
  }
});

test("raw refuses a tool the server does not list, and names the ones it has", async () => {
  const { sessions } = await harness();
  try {
    await assert.rejects(
      () => rawTool(sessions, guard).execute({ tool: "teleport" }, context()),
      /Chimera has no tool called "teleport"\. It has: status, get_input/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("a look on an empty machine fails with the sentence that opens one", async () => {
  const { sessions } = await harness();
  try {
    await assert.rejects(
      () => lookTool(sessions).execute({}, context()),
      /No project is open in Chimera\. Open a project first: chimera_raw with tool "open_project"/,
    );
  } finally {
    sessions.disposeAll();
  }
});
