import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { ChimeraClient, ChimeraConnectionError, ChimeraToolError } from "../src/mcp/client.ts";

const server = path.join(import.meta.dirname, "fake-server.mjs");

async function connect(environment: Record<string, string> = {}) {
  return await ChimeraClient.start({
    binary: process.execPath,
    args: [server],
    environment,
    log: () => {},
    defaultTimeoutMs: 5_000,
  });
}

test("the handshake lists the tools and keeps the server's method text", async () => {
  const client = await connect();
  try {
    assert.equal(client.serverInfo?.name, "chimera");
    assert.equal(client.serverInfo?.version, "fake-csx");
    assert.match(client.instructions, /list_cores/);
    const names = client.tools().map((tool) => tool.name);
    assert.ok(names.includes("status"));
    assert.ok(names.includes("screenshot"));
  } finally {
    client.dispose();
  }
});

test("a tool's JSON answer is parsed, not left as a string", async () => {
  const client = await connect();
  try {
    const facts = await client.callJson<{ machine_open: boolean; changes_allowed: boolean }>("status");
    assert.equal(facts.machine_open, false);
    assert.equal(facts.changes_allowed, true);
  } finally {
    client.dispose();
  }
});

test("a picture keeps its media type, and its bytes are a PNG", async () => {
  const client = await connect();
  try {
    await client.callJson("open_project", { path: "C:/games/gridWalker.win.chimeraProject" });
    const shot = await client.call("screenshot", { max_width: 320 });
    assert.equal(shot.images.length, 1);
    assert.equal(shot.images[0]!.mimeType, "image/png");
    const png = Buffer.from(shot.images[0]!.data, "base64");
    assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.equal((shot.json as { blank: boolean }).blank, true);
  } finally {
    client.dispose();
  }
});

test("a refused call keeps the engine's own words", async () => {
  const client = await connect();
  try {
    await assert.rejects(
      () => client.call("open_project", { path: "C:/games/missing.chimeraProject" }),
      (error: unknown) => {
        assert.ok(error instanceof ChimeraToolError);
        assert.match(error.message, /could not be opened: cannot read C:\/games\/missing/);
        assert.equal(error.tool, "open_project");
        return true;
      },
    );
  } finally {
    client.dispose();
  }
});

test("a tool the server does not have is a tool error, not a crash", async () => {
  const client = await connect();
  try {
    await assert.rejects(() => client.call("no_such_tool"), ChimeraToolError);
  } finally {
    client.dispose();
  }
});

test("a stopped client says so instead of writing to a dead pipe", async () => {
  const client = await connect();
  client.dispose();
  await assert.rejects(() => client.call("status"), ChimeraConnectionError);
});

test("a call that outlives its timeout fails with what to do next", async () => {
  const client = await connect();
  try {
    // The fake's `slow` answers after 400 ms, so a 50 ms budget always loses.
    await assert.rejects(
      () => client.call("slow", {}, { timeoutMs: 50 }),
      (error: unknown) => {
        assert.ok(error instanceof ChimeraConnectionError);
        assert.match(error.message, /no answer within/);
        return true;
      },
    );
  } finally {
    client.dispose();
  }
});
