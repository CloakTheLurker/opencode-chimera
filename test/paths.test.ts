import assert from "node:assert/strict";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { discoverInstalls, selectInstall } from "../src/install.ts";
import { OutsideRootsError, PathDiscoveryError, discoverPaths, guardPath, serverRoots } from "../src/paths.ts";

const root = path.resolve("C:/opencode-chimera-test");
const binary = path.join(root, "install", "dll", "chimera-mcp.exe");
const cores = path.join(root, "install", "Cores");

function fakeDisk(files: Record<string, "file" | "folder">, listing: Record<string, string[]> = {}) {
  return {
    exists: (candidate: string) => Object.keys(files).some((key) => samePath(key, candidate)),
    kind: (candidate: string) => {
      const hit = Object.entries(files).find(([key]) => samePath(key, candidate));
      return hit?.[1];
    },
    list: (directory: string) => listing[directory] ?? [],
  };
}

function samePath(left: string, right: string) {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

test("the binary option wins, and the cores folder is found beside it", () => {
  const disk = fakeDisk({ [binary]: "file", [cores]: "folder" });
  const paths = discoverPaths({
    projectDirectory: root,
    binary,
    exists: disk.exists,
    list: disk.list,
  });
  assert.equal(paths.binary.toLowerCase(), binary.toLowerCase());
  assert.equal(paths.cores?.toLowerCase(), cores.toLowerCase());
  assert.equal(paths.artifacts, path.join(root, ".chimera"));
  assert.equal(paths.work, path.join(root, ".chimera", "work"));
});

test("a missing binary fails with every place that was tried", () => {
  const disk = fakeDisk({});
  assert.throws(
    () =>
      discoverPaths({
        projectDirectory: root,
        binary: "C:/nope/chimera-mcp.exe",
        exists: disk.exists,
        list: disk.list,
        environment: {},
      }),
    (error: unknown) => {
      assert.ok(error instanceof PathDiscoveryError);
      assert.match(error.message, /CHIMERA_MCP/);
      assert.match(error.message, /C:\/nope\/chimera-mcp\.exe/);
      return true;
    },
  );
});

test("a files folder that does not exist is a loud error, not a silent skip", () => {
  const disk = fakeDisk({ [binary]: "file", [cores]: "folder" });
  assert.throws(
    () =>
      discoverPaths({
        projectDirectory: root,
        binary,
        files: [path.join(root, "games"), path.join(root, "not-there")],
        exists: disk.exists,
        list: disk.list,
      }),
    /do not exist/,
  );
});

test("the guard accepts what is inside a root, longer prefixes included", () => {
  const games = path.join(root, "games");
  assert.equal(guardPath(path.join(games, "game.gb"), [games]), path.resolve(games, "game.gb"));
});

test("the guard refuses a parent climb", () => {
  const games = path.join(root, "games");
  assert.throws(() => guardPath(path.join(games, "..", "secret.txt"), [games]), OutsideRootsError);
});

test("a sibling with the same prefix is not inside the root", () => {
  const games = path.join(root, "games");
  assert.throws(() => guardPath(path.join(root, "games2", "game.gb"), [games]), OutsideRootsError);
});

test("an empty path is refused before it becomes the working directory", () => {
  assert.throws(() => guardPath("  ", [root]), OutsideRootsError);
});

test("the server's roots are the work folder, the read folders and the cores", () => {
  const disk = fakeDisk({ [binary]: "file", [cores]: "folder" });
  const paths = discoverPaths({
    projectDirectory: root,
    binary,
    files: [],
    exists: disk.exists,
    list: disk.list,
  });
  assert.deepEqual(serverRoots(paths), [paths.work, paths.cores!]);
});

test("the build's own firmware folder is readable, and is not a games folder", () => {
  const firmware = path.join(root, "install", "Firmware");
  const disk = fakeDisk({ [binary]: "file", [cores]: "folder", [firmware]: "folder" });
  const paths = discoverPaths({
    projectDirectory: root,
    binary,
    files: [],
    exists: disk.exists,
    list: disk.list,
  });
  assert.equal(paths.firmware?.toLowerCase(), firmware.toLowerCase());
  assert.deepEqual(paths.files, []);
  assert.ok(serverRoots(paths).some((entry) => samePath(entry, firmware)));
  assert.equal(
    guardPath(path.join(firmware, "GBA_bios.rom"), serverRoots(paths)).toLowerCase(),
    path.resolve(firmware, "GBA_bios.rom").toLowerCase(),
  );
});

test("a build without a firmware folder has no such root", () => {
  const disk = fakeDisk({ [binary]: "file", [cores]: "folder" });
  const paths = discoverPaths({
    projectDirectory: root,
    binary,
    files: [],
    exists: disk.exists,
    list: disk.list,
  });
  assert.equal(paths.firmware, undefined);
});

test("one build listed twice is one entry, the one the plugin named", () => {
  const build = path.join(root, "chimera-csx", "build", "dll", "chimera-mcp.exe");
  const cores = path.join(root, "chimera-csx", "build", "Cores");
  const disk = fakeDisk({ [build]: "file", [cores]: "folder" });
  const installs = discoverInstalls({
    roots: [path.join(root, "chimera-csx", "build")],
    scan: false,
    exists: disk.exists,
  });
  assert.equal(installs.length, 1);
  assert.equal(installs[0]?.label, "build");
  assert.equal(path.resolve(installs[0]?.binary ?? ""), path.resolve(build));
});

test("a scan and an option naming the same program make one entry", () => {
  const build = path.join(root, "chimera-csx", "build", "dll", "chimera-mcp.exe");
  const cores = path.join(root, "chimera-csx", "build", "Cores");
  const disk = fakeDisk({ [build]: "file", [cores]: "folder" });
  const listing = { [path.resolve("C:/")]: ["chimera-csx"] };
  // The option names the build folder, the scan finds the checkout that holds
  // it: the same program, so the entry the option named is the one kept.
  const installs = discoverInstalls({
    roots: [path.join(root, "chimera-csx", "build")],
    scan: true,
    exists: (candidate: string) =>
      disk.exists(candidate) || samePath(candidate, path.join(root, "chimera-csx")),
    list: (directory: string) => {
      const at = Object.keys(listing).find((key) => samePath(key, directory));
      return at ? (listing[at] ?? []) : [];
    },
  });
  assert.equal(installs.length, 1);
  assert.equal(installs[0]?.explicit, true);
});

test("a folder's name carries the release or the commit, as the repos tag them", () => {
  const csx = path.join(root, "chimera-csx-1.7.0");
  const base = path.join(root, "chimera-win-x86_64-f269f7f6");
  const disk = fakeDisk({
    [path.join(csx, "dll", "chimera-mcp.exe")]: "file",
    [path.join(base, "bin", "chimera-mcp.exe")]: "file",
  });
  const installs = discoverInstalls({ roots: [csx, base], scan: false, exists: disk.exists });
  const fork = installs.find((entry) => entry.label === "chimera-csx-1.7.0");
  const nightly = installs.find((entry) => entry.label === "chimera-win-x86_64-f269f7f6");
  assert.equal(fork?.version, "1.7.0");
  assert.equal(fork?.revision, undefined);
  assert.equal(nightly?.version, undefined);
  assert.equal(nightly?.revision, "f269f7f6");
});

test("a build is chosen by its release, which is how the repos name one", () => {
  const installs = ["1.7.0", "1.6.1"].map((version) => ({
    label: `chimera-csx-${version}`,
    root: path.join(root, `chimera-csx-${version}`),
    binary: path.join(root, `chimera-csx-${version}`, "dll", "chimera-mcp.exe"),
    kind: "csx" as const,
    version,
    explicit: true,
  }));
  assert.equal(selectInstall(installs, "1.6.1")?.label, "chimera-csx-1.6.1");
  assert.equal(selectInstall(installs, "1.7.0")?.label, "chimera-csx-1.7.0");
  assert.equal(selectInstall(installs, "csx")?.label, "chimera-csx-1.7.0");
});

test("the newest release of a kind outranks an explicitly named older one", () => {
  const older = path.join(root, "chimera-csx-1.7.0");
  const newer = path.join(homedir(), "Documents", "chimera-csx-1.7.1");
  const base = path.join(root, "chimera-win-x86_64-f269f7f6");
  const disk = fakeDisk(
    {
      [path.join(older, "dll", "chimera-mcp.exe")]: "file",
      [older]: "folder",
      [path.join(newer, "dll", "chimera-mcp.exe")]: "file",
      [newer]: "folder",
      [path.join(base, "bin", "chimera-mcp.exe")]: "file",
      [base]: "folder",
    },
    { [path.join(homedir(), "Documents")]: ["chimera-csx-1.7.1"] },
  );
  const installs = discoverInstalls({ roots: [older, base], scan: true, exists: disk.exists, list: disk.list });
  assert.deepEqual(
    installs.map((entry) => entry.label),
    ["chimera-win-x86_64-f269f7f6", "chimera-csx-1.7.1", "chimera-csx-1.7.0"],
    "base ranks before the fork, newest first within a kind",
  );
  assert.equal(installs.find((entry) => entry.label === "chimera-csx-1.7.1")?.explicit, false);
  assert.equal(selectInstall(installs)?.label, "chimera-win-x86_64-f269f7f6", "no preference takes the newest base");
  assert.equal(selectInstall(installs, "csx")?.label, "chimera-csx-1.7.1", "a kind picks its newest");
  assert.equal(selectInstall(installs, "1.7.0")?.label, "chimera-csx-1.7.0", "a release still pins that release");
});
