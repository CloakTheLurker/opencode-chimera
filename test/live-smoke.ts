/**
 * The live check: the plugin's own client, both real builds, and the witness
 * project the engine's tests use. Skipped unless CHIMERA_LIVE=1.
 *
 *   CHIMERA_LIVE=1 node test/live-smoke.ts
 *
 * The CSX build is driven end to end on the witness project. Base Chimera is
 * connected and asked what it has, which proves its tool list and handshake,
 * without opening one of the machine's own games.
 *
 * With CHIMERA_LIVE_ZIP=1 a third pass runs on a release bundle: a zipped
 * GBA ROM is opened directly (the plugin unpacks the entry a slot takes)
 * and mGBA's firmware is auto-matched in the bundle's Firmware folder, so
 * the 2026-12-10 manual run is repeatable.
 */

import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ToolContext } from "@opencode/plugin/promise/tool";

import { makeGuard } from "../src/policy.ts";
import { Sessions } from "../src/session.ts";
import { branchTool } from "../src/tools/branch.ts";
import { inputTool } from "../src/tools/input.ts";
import { installTool } from "../src/tools/install.ts";
import { lookTool } from "../src/tools/look.ts";
import { projectTool } from "../src/tools/project.ts";
import { searchTool } from "../src/tools/search.ts";
import { tryTool } from "../src/tools/try.ts";
import type { Result } from "@opencode/plugin/promise/tool";

if (process.env.CHIMERA_LIVE !== "1") {
  process.stdout.write("live smoke skipped: set CHIMERA_LIVE=1 to run it\n");
  process.exit(0);
}

const csx = process.env.CHIMERA_CSX ?? "C:/chimera-csx";
const base = process.env.CHIMERA_BASE ?? "C:/Users/admin/Documents/chimera-win-x86_64-f269f7f6";
const bundle = process.env.CHIMERA_BUNDLE ?? "C:/Users/admin/Documents/chimera-csx-1.7.1";
const bundleZip =
  process.env.CHIMERA_ZIP ?? "C:/Users/admin/Documents/Roms/GBA/Crash Bandicoot Blast! (USA).zip";
const witness = `${csx}/build/tests/mcp-live-130/gridWalker.win.chimeraProject`;
const games = [
  process.env.CHIMERA_FILES ?? "C:/Users/admin/Documents/Roms",
  `${csx}/build/tests/mcp-live-130`,
];

const artifacts = await mkdtemp(path.join(tmpdir(), "chimera-live-"));
const sessions = new Sessions({
  projectDirectory: artifacts,
  config: {
    mode: "headless",
    allow: "always",
    // Pin the checkout by path: "csx" now means the newest release, and the
    // witness's Synth core lives only in the checkout's Cores.
    install: csx,
    installs: [csx, base, bundle],
    files: games,
    artifacts,
    log: process.env.CHIMERA_LIVE_LOG === "1" ? (line) => process.stderr.write(`[smoke] ${line}\n`) : undefined,
  },
});

const context = { sessionID: "ses_live" } as unknown as ToolContext;
const SESSION = "ses_live";
const guard = makeGuard("always");
const project = (action: string, args: Record<string, unknown> = {}) =>
  projectTool(sessions, { mode: "headless", allow: "always" }, guard).execute({ action, ...args }, context);

function textOf(result: Result): string {
  if (typeof result.content === "string") return result.content;
  return (result.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

let failures = 0;
function check(name: string, ok: boolean, detail: string) {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

try {
  const found = await installTool(sessions, guard).execute({ action: "list" }, context);
  const builds = (found.output as { installs: { kind: string; label: string }[] }).installs;
  check("both builds are found", builds.some((build) => build.kind === "csx") && builds.some((build) => build.kind === "base"), builds.map((build) => `${build.kind}:${build.label}`).join(", "));

  // CSX: the witness project, end to end.
  const opened = await project("open_project", { path: witness });
  check("csx opens the witness project", /gridWalker\.win/.test(textOf(opened)), textOf(opened));

  const looked = await lookTool(sessions).execute({ before: 4, after: 4 }, context);
  const lookFacts = looked.output as { frame: number; movie_length: number; picture: { path: string } };
  check("csx looks at frame 0 of 70", lookFacts.frame === 0 && lookFacts.movie_length === 70, `frame ${lookFacts.frame} of ${lookFacts.movie_length}`);
  const shotBytes = (await stat(lookFacts.picture.path)).size;
  check("csx writes a picture", shotBytes > 40, `${shotBytes} bytes at ${lookFacts.picture.path}`);

  const read = await inputTool(sessions, guard).execute({ action: "get", from: 0, count: 8 }, context);
  check("csx reads input lines", /\|\.[.A-Z]*\|\s*\(/.test(textOf(read)), textOf(read).split("\n")[1] ?? "");

  const tried = await tryTool(sessions, guard).execute(
    {
      press: [{ buttons: ["P1 A"], after: 4, hold: 3 }],
      advance: { frames: 8 },
      watch: [{ name: "ram0", domain: "RAM", address: 0, type: "u8" }],
      branch: { note: "live smoke" },
    },
    context,
  );
  const tryFacts = tried.output as { to: number; changes: unknown[]; branch?: { number?: number } };
  check("csx tries an edit and saves a branch", tryFacts.to >= 8 && tryFacts.branch?.number !== undefined, `to ${tryFacts.to}, ${tryFacts.changes.length} change(s), branch ${tryFacts.branch?.number}`);

  const started = await searchTool(sessions, guard).execute({ action: "start", domain: "RAM", size: 1 }, context);
  const filtered = await searchTool(sessions, guard).execute({ action: "filter", op: "not_equal" }, context);
  check(
    "csx searches memory",
    /candidates/.test(textOf(started)) && /candidates/.test(textOf(filtered)),
    `${textOf(started)} -> ${textOf(filtered)}`,
  );

  const branches = await branchTool(sessions, guard).execute({ action: "list" }, context);
  check("csx lists the branch it saved", /live smoke/.test(textOf(branches)), textOf(branches));

  await project("close");

  // Base: its own build, its own tool list.
  const moved = await installTool(sessions, guard).execute({ action: "use", install: "base" }, context);
  check("the session moves to base", /now running base/.test(textOf(moved)), textOf(moved));

  const cores = await project("list_cores");
  const coreCount = (cores.output as { cores?: unknown[] }).cores?.length ?? 0;
  check("base lists its cores", coreCount > 0, `${coreCount} cores`);

  const baseStatus = await project("close").then(() => null).catch(() => null);
  void baseStatus;
  const facts = sessions.state(SESSION).build ?? "";
  check("base says which build it is", facts.includes("chimera"), facts);

  // Optional: a release bundle, a zipped ROM, firmware auto-match (1.7.1 + mGBA).
  if (process.env.CHIMERA_LIVE_ZIP === "1") {
    const switched = await installTool(sessions, guard).execute({ action: "use", install: "1.7.1" }, context);
    check("the session moves to the 1.7.1 bundle", /1\.7\.1/.test(textOf(switched)), textOf(switched));
    const opened = await project("open_game", { core: "mGBA", game: bundleZip });
    check(
      "a zipped GBA ROM opens through the plugin",
      /extracted .*\.gba from .*\.zip/.test(textOf(opened)),
      textOf(opened),
    );
    check(
      "mGBA firmware auto-matched from the bundle Firmware folder",
      /firmware gba_bios\.bin auto-matched to .* \((sha1|name|stem)\)/.test(textOf(opened)),
      textOf(opened),
    );
    const played = await tryTool(sessions, guard).execute(
      { extend: true, advance: { frames: 80 }, branch: { note: "live zip smoke" } },
      context,
    );
    const playedFacts = played.output as { to: number; branch?: { number?: number } };
    check(
      "the zipped ROM boots past the BIOS and saves a branch",
      playedFacts.to >= 79 && playedFacts.branch?.number !== undefined,
      `to ${playedFacts.to}, branch ${playedFacts.branch?.number}`,
    );
    await project("close");
  }

  assert.equal(failures, 0, `${failures} live check(s) failed`);
  console.log("live smoke passed");
} finally {
  sessions.disposeAll();
}
