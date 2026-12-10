/**
 * Where a Chimera build lives, for both shapes of its bundle.
 *
 * Chimera base ships `bin/chimera-mcp.exe` and a `cores` folder; the CSX fork
 * ships `dll/chimera-mcp.exe` and `Cores`. Both are found here, each by what it
 * is, so one plugin drives either and the session says which one it is on.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export type InstallKind = "csx" | "base" | "chimera";

export interface Install {
  /** The folder's own name, which is what a person recognises. */
  label: string;
  root: string;
  binary: string;
  cores?: string;
  kind: InstallKind;
  /**
   * The release the folder names, as the fork's releases are tagged:
   * `chimera-csx-1.7.0` is `1.7.0`. Undefined for a folder named otherwise.
   */
  version?: string;
  /** The commit the folder names: `chimera-win-x86_64-f269f7f6` is `f269f7f6`. */
  revision?: string;
  /** Named by the plugin's options, so it is offered before a scanned one. */
  explicit?: boolean;
}

export interface InstallOptions {
  /** Folders to look in, before the usual places. */
  roots?: readonly string[];
  /** Look in the usual places too. true when left out. */
  scan?: boolean;
  environment?: NodeJS.ProcessEnv;
  exists?: (candidate: string) => boolean;
  list?: (directory: string) => string[];
}

const BINARY_NAMES = [
  ["dll", "chimera-mcp.exe"],
  ["dll", "chimera-mcp"],
  ["bin", "chimera-mcp.exe"],
  ["bin", "chimera-mcp"],
  // A checkout keeps its build apart from the bundle layout.
  ["build", "dll", "chimera-mcp.exe"],
  ["build", "bin", "chimera-mcp.exe"],
  ["chimera-mcp.exe"],
  ["chimera-mcp"],
] as const;

const CORES_NAMES = ["Cores", "cores", "build/Cores", "build/cores"] as const;

/** Every Chimera found, base first, then the fork; within a kind, the newest release first. */
export function discoverInstalls(options: InstallOptions = {}): Install[] {
  const environment = options.environment ?? process.env;
  const exists = options.exists ?? existsSync;
  const list = options.list ?? defaultList;

  const roots: string[] = [];
  const add = (candidate: string | undefined) => {
    if (!candidate) return;
    const resolved = path.resolve(candidate);
    if (!roots.some((known) => samePath(known, resolved))) roots.push(resolved);
  };

  for (const root of options.roots ?? []) add(root);
  const fromEnvironment = environment.CHIMERA_MCP;
  if (fromEnvironment) {
    // The variable names the program; its install is the folder two levels up
    // (`dll/` or `bin/`), which is how both bundles are laid out.
    add(path.dirname(path.dirname(path.resolve(fromEnvironment))));
  }
  const usual =
    options.scan === false
      ? []
      : [path.join(homedir(), "Documents"), path.join(homedir(), "Downloads"), "C:/"];
  for (const base of usual) {
    for (const entry of list(base)) {
      if (!/^chimera[-_.]/i.test(entry) && !/^chimera$/i.test(entry)) continue;
      const full = path.join(base, entry);
      if (isFolder(full, exists)) add(full);
    }
  }

  const installs: Install[] = [];
  const asked = (options.roots ?? []).map((root) => path.resolve(root));
  for (const root of roots) {
    const binary = BINARY_NAMES.map((parts) => path.join(root, ...parts)).find(
      (candidate) => isFile(candidate, exists),
    );
    if (!binary) continue;
    const cores = CORES_NAMES.map((name) => path.join(root, name)).find((candidate) =>
      isFolder(candidate, exists),
    );
    installs.push({
      label: path.basename(root),
      root,
      binary,
      ...(cores ? { cores } : {}),
      kind: kindOf(root),
      ...named(path.basename(root)),
      explicit: asked.some((folder) => samePath(folder, root)),
    });
  }

  // A checkout names its build folder `build`, and a scan of C:/ also finds
  // `chimera-csx` whose `build/dll` is the same program: one build, one entry,
  // the one named in the plugin's options.
  const unique = new Map<string, Install>();
  for (const install of installs) {
    const key = path.resolve(install.binary).toLowerCase();
    const known = unique.get(key);
    if (!known || (install.explicit === true && known.explicit !== true)) unique.set(key, install);
  }

  // Base before the fork, and the newest release first within a kind:
  // being named in the options used to outrank a newer scanned folder, so
  // an explicit 1.7.0 silently beat a 1.7.1 the scan found. Explicitness is
  // now only a tiebreak; naming a release still pins it through
  // selectInstall's version match.
  const rank: Record<InstallKind, number> = { base: 0, csx: 1, chimera: 2 };
  return [...unique.values()].sort(
    (left, right) =>
      rank[left.kind] - rank[right.kind] ||
      compareVersions(right.version, left.version) ||
      Number(right.explicit === true) - Number(left.explicit === true) ||
      right.label.localeCompare(left.label, undefined, { numeric: true }) ||
      left.root.localeCompare(right.root),
  );
}

/** Positive when `a` is the newer release; a named release outranks an unnamed build. */
function compareVersions(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  const partsA = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const partsB = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i += 1) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Chooses one: by label, by kind (`base`, `csx`), by release version (`1.7.0`),
 * by commit, or by a folder path. With no preference the first in ranked
 * order is taken, which is the newest base, then the newest fork.
 */
export function selectInstall(installs: readonly Install[], preference?: string): Install | undefined {
  if (installs.length === 0) return undefined;
  const wanted = preference?.trim().toLowerCase();
  if (!wanted) return installs[0];
  return (
    installs.find((install) => install.label.toLowerCase() === wanted) ??
    installs.find((install) => install.version?.toLowerCase() === wanted) ??
    installs.find((install) => install.revision?.toLowerCase() === wanted) ??
    installs.find((install) => install.kind === wanted) ??
    installs.find((install) => samePath(install.root, preference ?? "")) ??
    installs.find((install) => install.root.toLowerCase().startsWith(wanted))
  );
}

/** The release or commit a folder's name carries, as the repos tag them. */
function named(label: string): { version?: string; revision?: string } {
  const version = /(?:^|[-_.])v?(\d+\.\d+\.\d+)$/.exec(label)?.[1];
  if (version) return { version };
  const revision = /[-_.]([0-9a-f]{7,40})$/i.exec(label)?.[1];
  return revision ? { revision } : {};
}

function kindOf(root: string): InstallKind {
  if (/csx/i.test(root)) return "csx";
  if (/chimera[-_](win|linux|macos|osx)/i.test(path.basename(root))) return "base";
  return "chimera";
}

function isFile(candidate: string, exists: (candidate: string) => boolean): boolean {
  if (!exists(candidate)) return false;
  try {
    return statSync(candidate).isFile();
  } catch {
    return true;
  }
}

function isFolder(candidate: string, exists: (candidate: string) => boolean): boolean {
  if (!exists(candidate)) return false;
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return true;
  }
}

function samePath(left: string, right: string): boolean {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

function defaultList(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}
