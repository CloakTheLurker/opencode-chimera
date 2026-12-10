/**
 * open_game's two measured papercuts, handled in the plugin (2026-12-10):
 * a `.zip` no slot takes is refused by the engine by name, so the plugin
 * unpacks the entry a slot can take into the work folder; and firmware a
 * core declares is matched in the build's Firmware folder by SHA1 (the
 * bundle's `GBA_bios.rom` for mGBA's `gba_bios.bin`), instead of making
 * the caller hand-map it. The fake server refuses mGBA without its BIOS
 * while bios is on, the way the real core answers.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";

import type { Result, ToolContext } from "@opencode/plugin/promise/tool";

import { ChimeraClient } from "../src/mcp/client.ts";
import type { ResolvedPaths } from "../src/paths.ts";
import { makeGuard } from "../src/policy.ts";
import { Sessions } from "../src/session.ts";
import { mediaTool } from "../src/tools/media.ts";
import { projectTool } from "../src/tools/project.ts";

const SESSION = "ses_opening";
const server = path.join(import.meta.dirname, "fake-server.mjs");
const guard = makeGuard("always");

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A minimal zip: stored entries, or deflated when asked. */
function zip(entries: { name: string; data: Buffer; deflate?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.deflate ? 8 : 0;
    const body = entry.deflate ? deflateRawSync(entry.data) : entry.data;
    const crc = crc32(entry.data);
    const name = Buffer.from(entry.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const centralStart = offset;
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

async function harness(firmwareFiles: Record<string, string> = {}) {
  const artifacts = await mkdtemp(path.join(tmpdir(), "chimera-opening-test-"));
  const games = path.join(artifacts, "games");
  const firmware = path.join(artifacts, "Firmware");
  await mkdir(games, { recursive: true });
  await mkdir(firmware, { recursive: true });
  for (const [name, borne] of Object.entries(firmwareFiles)) {
    await writeFile(path.join(firmware, name), borne);
  }
  const paths: ResolvedPaths = {
    binary: process.execPath,
    cores: artifacts,
    artifacts,
    work: path.join(artifacts, "work"),
    shots: path.join(artifacts, "shots"),
    files: [games],
    firmware,
    installs: [],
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
  const project = projectTool(sessions, { mode: "headless", allow: "always" }, guard);
  const openGame = (args: Record<string, unknown>) =>
    project.execute({ action: "open_game", ...args }, context());
  return { artifacts, games, firmware, paths, sessions, openGame };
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

test("open_game unpacks a zip no slot takes and opens the entry a slot takes", async () => {
  const { games, paths, sessions, openGame } = await harness();
  try {
    const zipPath = path.join(games, "game.zip");
    await writeFile(zipPath, zip([{ name: "game.testrom", data: Buffer.from("ROMBYTES"), deflate: true }]));
    const result = await openGame({ core: "Synth", game: zipPath });
    assert.match(contents(result), /extracted game\.testrom from game\.zip/);
    const extracted = path.join(paths.work, "unzipped", "game", "game.testrom");
    assert.equal(await readFile(extracted, "utf8"), "ROMBYTES");
  } finally {
    sessions.disposeAll();
  }
});

test("open_game unpacks a zip named in the files slot map too", async () => {
  const { games, sessions, openGame } = await harness();
  try {
    const zipPath = path.join(games, "game.zip");
    await writeFile(zipPath, zip([{ name: "game.bin", data: Buffer.from("ROMSLOT") }]));
    const result = await openGame({ core: "Synth", files: { rom: [zipPath] } });
    assert.match(contents(result), /extracted game\.bin from game\.zip/);
  } finally {
    sessions.disposeAll();
  }
});

test("a zip a slot declares is passed to the engine untouched", async () => {
  const { games, paths, sessions, openGame } = await harness();
  try {
    const zipPath = path.join(games, "mods.zip");
    await writeFile(zipPath, zip([{ name: "mod.bin", data: Buffer.from("MOD") }]));
    const result = await openGame({ core: "sonic3air", game: zipPath });
    assert.doesNotMatch(contents(result), /extracted/);
    assert.equal(existsSync(path.join(paths.work, "unzipped")), false);
  } finally {
    sessions.disposeAll();
  }
});

test("a zip holding nothing a slot takes is refused in one sentence", async () => {
  const { games, sessions, openGame } = await harness();
  try {
    const zipPath = path.join(games, "game.zip");
    await writeFile(zipPath, zip([{ name: "readme.txt", data: Buffer.from("hi") }]));
    await assert.rejects(
      () => openGame({ core: "Synth", game: zipPath }),
      /game\.zip is a zip holding readme\.txt, and no entry is a kind of file a slot takes/,
    );
  } finally {
    sessions.disposeAll();
  }
});

test("firmware auto-matches by SHA1 in the build's Firmware folder", async () => {
  const { games, sessions, openGame } = await harness({ "GBA_bios.rom": "BIOS" });
  try {
    const rom = path.join(games, "game.gba");
    await writeFile(rom, "ROM");
    const result = await openGame({ core: "mGBA", game: rom });
    assert.match(contents(result), /firmware gba_bios\.bin auto-matched to .*GBA_bios\.rom \(sha1\)/);
  } finally {
    sessions.disposeAll();
  }
});

test("firmware the settings do not require is not filled", async () => {
  const { games, sessions, openGame } = await harness({ "GBA_bios.rom": "BIOS" });
  try {
    const rom = path.join(games, "game.gba");
    await writeFile(rom, "ROM");
    const result = await openGame({ core: "mGBA", game: rom, settings: { bios: "off" } });
    assert.doesNotMatch(contents(result), /auto-matched/);
  } finally {
    sessions.disposeAll();
  }
});

test("required firmware with no match in the folder surfaces the engine's refusal", async () => {
  const { games, sessions, openGame } = await harness();
  try {
    const rom = path.join(games, "game.gba");
    await writeFile(rom, "ROM");
    await assert.rejects(() => openGame({ core: "mGBA", game: rom }), /gba_bios\.bin is required/);
  } finally {
    sessions.disposeAll();
  }
});

test("media captures inside the work folder and moves the pictures to the shots folder", async () => {
  // Measured on 1.7.1: capture_series refuses a folder outside --work, which
  // the shots folder is. The plugin captures under work/shots/<session> and
  // moves the PNGs to shots/<session>, where `look` puts its own.
  const { games, paths, sessions, openGame } = await harness();
  try {
    const rom = path.join(games, "game.testrom");
    await writeFile(rom, "ROM");
    await openGame({ core: "Synth", game: rom });
    const result = await mediaTool(sessions, guard).execute({ every: 2, count: 3, first: 0 }, context());
    const output = result.output as { folder: string };
    assert.equal(output.folder, path.join(paths.shots, SESSION));
    for (const frame of [0, 1, 2]) {
      assert.equal(existsSync(path.join(paths.shots, SESSION, `shot-${frame}.png`)), true, `shot-${frame}.png moved`);
    }
    assert.match(contents(result), /pictures in .*shots[\\/]ses_opening/);
  } finally {
    sessions.disposeAll();
  }
});

test("open_project auto-matches the firmware its saved core declares", async () => {
  const { games, sessions } = await harness({ "GBA_bios.rom": "BIOS" });
  try {
    const file = path.join(games, "needsbios.chimeraProject");
    await writeFile(file, JSON.stringify({ core: { name: "mGBA" }, settings: {} }));
    const result = await projectTool(sessions, { mode: "headless", allow: "always" }, guard).execute(
      { action: "open_project", path: file },
      context(),
    );
    assert.match(contents(result), /firmware gba_bios\.bin auto-matched to .*GBA_bios\.rom \(sha1\)/);
  } finally {
    sessions.disposeAll();
  }
});

test("a firmware mapped by hand wins over the auto-match", async () => {
  const { games, sessions, openGame } = await harness({ "GBA_bios.rom": "BIOS" });
  try {
    const rom = path.join(games, "game.gba");
    const manual = path.join(games, "manual.bin");
    await writeFile(rom, "ROM");
    await writeFile(manual, "BIOS");
    const result = await openGame({
      core: "mGBA",
      game: rom,
      firmware: { "gba_bios.bin": manual },
    });
    assert.doesNotMatch(contents(result), /auto-matched/);
  } finally {
    sessions.disposeAll();
  }
});
