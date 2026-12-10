/**
 * Where Chimera is, which build, where its folders are, and what the plugin may
 * touch.
 *
 * A windowless server limits every path it accepts to the folders it was started
 * with, and writes only inside its work folder. The plugin keeps the same rule
 * in front of the model, so a mistake is a sentence the agent can act on rather
 * than a refusal from inside the engine.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { discoverInstalls, selectInstall, type Install } from "./install.ts";

export class PathDiscoveryError extends Error {
  readonly tried: string[];

  constructor(message: string, tried: string[]) {
    super(
      `${message}\nTried:\n${tried.map((entry) => `  ${entry}`).join("\n")}\n` +
        `Set the plugin's "binary" option, "install" to csx or base, or CHIMERA_MCP to a server program.`,
    );
    this.name = "PathDiscoveryError";
    this.tried = tried;
  }
}

export class OutsideRootsError extends Error {
  readonly requested: string;
  readonly roots: string[];

  constructor(requested: string, roots: string[]) {
    super(
      `${requested} is outside the folders this Chimera server may use: ${roots.join(", ")}. ` +
        `Give a path inside one of them.`,
    );
    this.name = "OutsideRootsError";
    this.requested = requested;
    this.roots = roots;
  }
}

export interface DiscoveryOptions {
  projectDirectory: string;
  /** The full path of a server binary, which wins over everything else. */
  binary?: string;
  cores?: string;
  files?: readonly string[];
  work?: string;
  artifacts?: string;
  /** A label, a kind (`csx`, `base`) or a folder, choosing among the builds found. */
  install?: string;
  /** Extra folders to look in for a build. */
  installs?: readonly string[];
  /** Look for builds in the usual places too. true when left out. */
  installScan?: boolean;
  environment?: NodeJS.ProcessEnv;
  /** Injected for tests. */
  exists?: (candidate: string) => boolean;
  /** Injected for tests: the entries of a directory, or an empty list. */
  list?: (directory: string) => string[];
}

export interface ResolvedPaths {
  binary: string;
  /** Undefined when the build has no cores folder: window mode does not need one. */
  cores?: string;
  artifacts: string;
  work: string;
  shots: string;
  /** The folders a windowless server is allowed to read from. */
  files: string[];
  /**
   * The build's own firmware folder, when it ships one. Readable, never a place
   * to write: it lets a core find the BIOS the bundle already carries.
   */
  firmware?: string;
  /** The build this session runs, when one was found rather than pointed at. */
  install?: Install;
  /** Every build found, so a session can be moved to another. */
  installs: Install[];
}

/**
 * Finds the server and the folders, or fails with everything it tried. It reads
 * the disk and nothing else: no download, no network, no guessing at a version.
 */
export function discoverPaths(options: DiscoveryOptions): ResolvedPaths {
  const environment = options.environment ?? process.env;
  const exists = options.exists ?? ((candidate: string) => existsSync(candidate));
  const list = options.list ?? defaultList;

  const installs = discoverInstalls({
    roots: options.installs ?? [],
    scan: options.installScan !== false,
    environment,
    exists,
    list,
  });
  const install = selectInstall(installs, options.install);

  const tried: string[] = [];
  const consider = (label: string, candidate: string | undefined) => {
    if (!candidate) return;
    tried.push(`${label}: ${candidate}`);
  };
  consider("the binary option", options.binary);
  for (const found of installs) consider(`${found.kind} build`, found.binary);
  consider("CHIMERA_MCP", environment.CHIMERA_MCP);
  consider("PATH", "chimera-mcp.exe");

  const binary = [options.binary, install?.binary, environment.CHIMERA_MCP, "chimera-mcp.exe"].find(
    (candidate): candidate is string => Boolean(candidate) && looksLikeFile(candidate!, exists),
  );
  if (!binary) {
    throw new PathDiscoveryError(
      installs.length > 0
        ? "No runnable chimera-mcp was found in the builds that were found."
        : "No chimera-mcp was found: no Chimera base or CSX build was seen.",
      tried,
    );
  }

  const artifacts = path.resolve(options.artifacts ?? path.join(options.projectDirectory, ".chimera"));
  const work = path.resolve(options.work ?? path.join(artifacts, "work"));
  const installFolder = path.dirname(path.dirname(path.resolve(binary)));
  const cores =
    (options.cores && looksLikeFolder(options.cores, exists) ? path.resolve(options.cores) : undefined) ??
    install?.cores ??
    ["Cores", "cores"]
      .map((name) => path.join(installFolder, name))
      .find((candidate) => looksLikeFolder(candidate, exists));
  // A CSX bundle carries the BIOS files its cores ask for. The folder is not a
  // game folder, so it stays out of `files` and only becomes a readable root.
  const firmware = ["Firmware", "firmware"]
    .map((name) => path.join(installFolder, name))
    .find((candidate) => looksLikeFolder(candidate, exists));

  const asked = options.files ?? defaultFiles(exists);
  const files = asked.map((folder) => path.resolve(folder)).filter((folder) => looksLikeFolder(folder, exists));
  if (asked.length > files.length) {
    const missing = asked.filter((folder) => !looksLikeFolder(path.resolve(folder), exists));
    throw new PathDiscoveryError(
      `These folders to read games from do not exist: ${missing.join(", ")}.`,
      tried,
    );
  }

  return {
    binary: path.resolve(binary),
    ...(cores ? { cores } : {}),
    ...(firmware ? { firmware } : {}),
    artifacts,
    work,
    shots: path.join(artifacts, "shots"),
    files,
    ...(install ? { install } : {}),
    installs,
  };
}

/**
 * Resolves a path a model asked for and proves it is inside one of the roots.
 * Both sides are resolved and compared the way Windows compares paths, so a
 * sibling such as `C:/games2` cannot pass for `C:/games`.
 */
export function guardPath(requested: string, roots: readonly string[]): string {
  if (!requested || requested.trim() === "") {
    throw new OutsideRootsError("(an empty path)", [...roots]);
  }
  const resolved = path.resolve(requested);
  const inside = roots.some((root) => {
    const relative = path.relative(path.resolve(root), resolved);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  });
  if (!inside) throw new OutsideRootsError(resolved, [...roots]);
  return resolved;
}

/** The roots a windowless server was started with, as the guard sees them. */
export function serverRoots(paths: ResolvedPaths): string[] {
  return [
    paths.work,
    ...paths.files,
    ...(paths.cores ? [paths.cores] : []),
    ...(paths.firmware ? [paths.firmware] : []),
  ];
}

/** The games folder this machine keeps, when the option names none. */
export function defaultFiles(exists: (candidate: string) => boolean = existsSync): string[] {
  const candidate = path.join(homedir(), "Documents", "Roms");
  return exists(candidate) ? [candidate] : [];
}

function looksLikeFile(candidate: string, exists: (candidate: string) => boolean): boolean {
  if (!exists(candidate)) return false;
  try {
    return statSync(candidate).isFile();
  } catch {
    return true;
  }
}

function looksLikeFolder(candidate: string, exists: (candidate: string) => boolean): boolean {
  if (!exists(candidate)) return false;
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return true;
  }
}

function defaultList(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}
