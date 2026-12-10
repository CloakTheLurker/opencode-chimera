/**
 * The host contract measured live on 2026-12-10: a tool result that carries
 * `output` is refused ("Tool result declared output without an output
 * schema") when the tool declares no schema for it, and in Code Mode an
 * output holding `undefined` fields is refused again ("Expected JSON
 * value"). Every tool therefore declares ANY_OUTPUT, and registration wraps
 * each execute in withJsonOutput. These tests pin both halves; the factory
 * tests elsewhere call execute directly and would not have caught either.
 */

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { Info, Result, ToolContext } from "@opencode/plugin/promise/tool";

import { withJsonOutput } from "../src/index.ts";
import { ChimeraClient } from "../src/mcp/client.ts";
import type { ResolvedPaths } from "../src/paths.ts";
import { makeGuard } from "../src/policy.ts";
import { Sessions } from "../src/session.ts";
import { ANY_OUTPUT } from "../src/tools/shared.ts";
import { branchTool } from "../src/tools/branch.ts";
import { guideTool } from "../src/tools/guide.ts";
import { inputTool } from "../src/tools/input.ts";
import { installTool } from "../src/tools/install.ts";
import { lookTool } from "../src/tools/look.ts";
import { luaTool } from "../src/tools/lua.ts";
import { mediaTool } from "../src/tools/media.ts";
import { modeTool } from "../src/tools/mode.ts";
import { probeTool } from "../src/tools/probe.ts";
import { projectTool } from "../src/tools/project.ts";
import { rawTool } from "../src/tools/raw.ts";
import { searchTool } from "../src/tools/search.ts";
import { statusTool } from "../src/tools/status.ts";
import { tryTool } from "../src/tools/try.ts";

const SESSION = "ses_output";
const guard = makeGuard("always");
const server = path.join(import.meta.dirname, "fake-server.mjs");

function context(): ToolContext {
  return { sessionID: SESSION } as unknown as ToolContext;
}

async function harness(spawnFake = false) {
  const artifacts = await mkdtemp(path.join(tmpdir(), "chimera-output-test-"));
  const paths: ResolvedPaths = {
    binary: process.execPath,
    cores: artifacts,
    artifacts,
    work: path.join(artifacts, "work"),
    shots: path.join(artifacts, "shots"),
    installs: [],
    files: [],
  };
  return new Sessions({
    projectDirectory: artifacts,
    paths,
    config: { mode: "headless", allow: "always" },
    ...(spawnFake
      ? {
          spawn: async () =>
            await ChimeraClient.start({
              binary: process.execPath,
              args: [server],
              log: () => {},
              defaultTimeoutMs: 5_000,
            }),
        }
      : {}),
  });
}

test("every tool declares the output schema the host requires", async () => {
  const sessions = await harness();
  const tools: Info[] = [
    statusTool(sessions),
    guideTool(),
    lookTool(sessions),
    luaTool(sessions, guard),
    tryTool(sessions, guard),
    inputTool(sessions, guard),
    searchTool(sessions, guard),
    branchTool(sessions, guard),
    projectTool(sessions, { mode: "headless", allow: "always" }, guard),
    mediaTool(sessions, guard),
    probeTool(sessions),
    installTool(sessions, guard),
    modeTool(sessions),
    rawTool(sessions, guard),
  ];
  assert.equal(tools.length, 14);
  for (const tool of tools) {
    assert.equal(tool.output, ANY_OUTPUT, `chimera_${tool.name} must declare an output schema`);
  }
});

test("the registration wrapper drops undefined fields and non-finite numbers", async () => {
  const fake = {
    name: "fake",
    description: "a tool whose answer carries absent fields",
    input: { type: "object", properties: {}, additionalProperties: false },
    output: ANY_OUTPUT,
    execute: async () =>
      ({
        output: { keep: 1, gone: undefined, nan: Number.NaN, list: [undefined, 2], nested: { gone: undefined, keep: "x" } },
        content: [{ type: "text", text: "hi" }],
      }) as unknown as Result,
  } as unknown as Info;
  const wrapped = withJsonOutput(fake);
  const result = await wrapped.execute({}, context());
  assert.deepEqual(result.output, { keep: 1, nan: null, list: [null, 2], nested: { keep: "x" } });
  assert.deepEqual(JSON.parse(JSON.stringify(result.output)), result.output, "output is a JSON value");
  assert.deepEqual(result.content, [{ type: "text", text: "hi" }], "text content is untouched");
});

test("the wrapper leaves a result with no output alone", async () => {
  const bare = {
    name: "bare",
    description: "no structured output",
    input: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => ({ content: [{ type: "text", text: "hi" }] }) as unknown as Result,
  } as unknown as Info;
  const result = await withJsonOutput(bare).execute({}, context());
  assert.equal(result.output, undefined);
  assert.deepEqual(result.content, [{ type: "text", text: "hi" }]);
});

test("a wrapped status answer is JSON-clean even with no machine open", async () => {
  const sessions = await harness(true);
  try {
    const result = await withJsonOutput(statusTool(sessions)).execute({}, context());
    assert.deepEqual(
      JSON.parse(JSON.stringify(result.output)),
      result.output,
      "idle status carries absent fields (build, channel, project) that must not reach the host",
    );
  } finally {
    sessions.disposeAll();
  }
});
