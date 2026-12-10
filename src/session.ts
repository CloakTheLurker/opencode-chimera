/**
 * One Chimera server per OpenCode session, and what is known about the machine
 * behind it.
 *
 * OpenCode's own MCP support connects a server per directory and shares it by
 * every session there; a windowless Chimera holds one machine for its whole
 * process, so two agents would take turns closing each other's movie. This
 * registry keys the child by session instead, starts it on the first call, and
 * stops it when the session's work is over.
 */

import path from "node:path";

import { selectInstall, type Install } from "./install.ts";
import { ChimeraClient } from "./mcp/client.ts";
import { BUSY_WINDOW_TEXT, NO_MACHINE_TEXT, NO_WINDOW_TEXT } from "./mcp/protocol.ts";
import { discoverPaths, type ResolvedPaths } from "./paths.ts";

export type Mode = "auto" | "window" | "headless";
export type Allow = "ask" | "always" | "read-only";

export interface PluginConfig {
  mode: Mode;
  allow: Allow;
  /** The name a window serves under; the same word for Chimera and for the server. */
  name?: string;
  binary?: string;
  /** A label, a kind ("csx", "base") or a folder, choosing the build to run. */
  install?: string;
  /** Extra folders to look in for a build. */
  installs?: string[];
  /** Look for builds in the usual places too. true when left out. */
  installScan?: boolean;
  cores?: string;
  files?: string[];
  work?: string;
  artifacts?: string;
  /** `open: "gridWalker"` looks the name up here and opens that path. */
  projects?: Record<string, string>;
  idleMs?: number;
  /** How long an `auto` window child with no machine holds the pipe. 2 minutes when left out. */
  windowIdleMs?: number;
  log?: (line: string) => void;
}

/** Facts every look asks for, in the engine's own names. */
export interface StatusFacts {
  machine_open?: boolean;
  project?: string;
  project_file?: string;
  unsaved_changes?: boolean;
  paused?: boolean;
  changes_allowed?: boolean;
  core?: string;
  system?: string;
  frame?: number;
  movie_length?: number;
  picture?: { width?: number; height?: number };
  buttons?: string[];
  axes?: { name?: string; rest?: number; active?: boolean }[];
  watches?: unknown[];
  [key: string]: unknown;
}

export interface SessionState {
  sessionID: string;
  mode: Mode;
  /** Which way this session actually reaches Chimera, once it has connected. */
  channel?: "window" | "headless";
  paths: ResolvedPaths;
  client?: ChimeraClient;
  facts?: StatusFacts;
  /** The server's own sentence when it has no window or no machine. */
  idleText?: string;
  /** What the connected server says it is, as it says it. */
  build?: string;
  lastBranch?: string;
  /** The first Lua Console line this session has not read yet. */
  luaCursor?: number;
  shotCount: number;
  startedAt: number;
}

export interface SessionsOptions {
  projectDirectory: string;
  config: PluginConfig;
  /** Injected for tests: the paths this session uses, instead of discovering them. */
  paths?: ResolvedPaths;
  /** Injected for tests: the default starts a real child. */
  spawn?: (paths: ResolvedPaths, mode: Exclude<Mode, "auto">, config: PluginConfig) => Promise<ChimeraClient>;
}

/** Where the plugin writes its own artifacts. */
export function shotsFolder(state: SessionState): string {
  const safe = state.sessionID.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 40) || "session";
  return path.join(state.paths.shots, safe);
}

export class Sessions {
  private readonly options: SessionsOptions;
  private readonly states = new Map<string, SessionState>();
  private readonly spawn: NonNullable<SessionsOptions["spawn"]>;
  /** One idle timer a session, so a child nobody uses does not stay forever. */
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(options: SessionsOptions) {
    this.options = options;
    this.spawn = options.spawn ?? defaultSpawn;
  }

  /** The state for a session, with its paths discovered once. */
  state(sessionID: string): SessionState {
    const existing = this.states.get(sessionID);
    if (existing) return existing;
    const paths =
      this.options.paths ??
      discoverPaths({
        projectDirectory: this.options.projectDirectory,
        binary: this.options.config.binary,
        install: this.options.config.install,
        installs: this.options.config.installs,
        installScan: this.options.config.installScan,
        cores: this.options.config.cores,
        files: this.options.config.files,
        work: this.options.config.work,
        artifacts: this.options.config.artifacts,
      });
    const state: SessionState = {
      sessionID,
      mode: this.options.config.mode,
      paths,
      shotCount: 0,
      startedAt: Date.now(),
    };
    this.states.set(sessionID, state);
    return state;
  }

  /** The connected client, starting one if this session has none. */
  async connect(sessionID: string): Promise<{ state: SessionState; client: ChimeraClient }> {
    const state = this.state(sessionID);
    if (state.client && !state.client.isClosed) {
      this.armIdle(sessionID);
      return { state, client: state.client };
    }

    const requested: Exclude<Mode, "auto"> =
      state.mode === "auto" ? (state.paths.cores ? "window" : "headless") : state.mode;

    if (requested === "window") {
      const client = await this.spawn(state.paths, "window", this.options.config);
      state.client = client;
      state.channel = "window";
      state.mode = state.mode === "auto" ? "auto" : "window";
      // `auto` keeps the window when one is serving, and takes a machine of its
      // own when the window's server is stopped. The window's answer is the
      // only way to tell, and it is the sentence a person would see too.
      if (state.mode === "auto") {
        const text = await this.probeIdle(client);
        if (text !== undefined) {
          client.dispose();
          state.client = undefined;
          return await this.connectHeadless(state);
        }
      }
      this.armIdle(sessionID);
      return { state, client };
    }
    return await this.connectHeadless(state);
  }

  /** Asks the server where it is, and remembers what it said. */
  async refresh(sessionID: string): Promise<{ state: SessionState; facts: StatusFacts }> {
    const { state, client } = await this.connect(sessionID);
    let facts: StatusFacts;
    try {
      facts = await client.callJson<StatusFacts>("status");
    } catch (error) {
      // A window whose server is stopped answers every call with its own
      // sentence. That is a state to report, not a broken connection.
      const text = error instanceof Error ? error.message : String(error);
      if (client.isIdle(text)) {
        state.facts = { machine_open: false };
        state.idleText = text;
        state.build = `${client.serverInfo?.name ?? "chimera"} ${client.serverInfo?.version ?? "unknown"}`;
        return { state, facts: state.facts };
      }
      throw error;
    }
    state.facts = facts;
    // The server's own words when it gave any: a stopped window's sentence is
    // more use than the plugin's generic "no machine". A window held by another
    // agent gets a sentence naming the holder, since pressing Start is not what
    // frees it.
    const ownIdle = typeof facts.idle === "string" ? facts.idle : undefined;
    state.idleText =
      facts.machine_open === false
        ? ownIdle && ownIdle.includes(BUSY_WINDOW_TEXT)
          ? "Another agent is connected to this Chimera window, and it takes one at a time. " +
            "That session frees it when it stops, or press Start again in Tools > MCP Server... after it does."
          : (ownIdle ?? NO_MACHINE_TEXT)
        : undefined;
    state.build = `${client.serverInfo?.name ?? "chimera"} ${client.serverInfo?.version ?? "unknown"}`;
    return { state, facts };
  }

  /** The builds this machine has, for a session to choose among. */
  installs(sessionID: string): ResolvedPaths["installs"] {
    return this.state(sessionID).paths.installs;
  }

  /**
   * Moves a session to another build. A machine that is open stands in the way
   * when it has input that was never saved: the switch would drop it, and
   * nothing here saves anything on its own.
   */
  async useInstall(sessionID: string, preference: string): Promise<{ state: SessionState; install?: Install }> {
    const state = this.state(sessionID);
    if (this.options.config.binary) {
      throw new Error(
        'The plugin\'s "binary" option pins one build, so it cannot switch. Remove "binary" and name one ' +
          'with "install": "csx" or "install": "base" instead.',
      );
    }
    // Ask the machine how it stands now: a cached answer may predate the edit
    // that made it unsaved, and this check is the one that protects that edit.
    const { facts } = await this.refresh(sessionID);
    if (facts.machine_open === true && facts.unsaved_changes === true) {
      throw new Error(
        `A machine is open with unsaved changes (${facts.project ?? "a project"}). ` +
          'Save it first: chimera_project { "action": "save" }, then switch builds.',
      );
    }
    const installs = state.paths.installs;
    const chosen = selectInstall(installs, preference);
    if (!chosen) {
      throw new Error(
        `No Chimera build matches "${preference}". Found: ` +
          (installs.length
            ? installs
                .map(
                  (entry) =>
                    `${entry.kind} (${entry.label}${entry.version ? `, ${entry.version}` : entry.revision ? `, ${entry.revision}` : ""})`,
                )
                .join(", ")
            : "none"),
      );
    }
    if (state.paths.install && state.paths.install.label === chosen.label) return { state, install: chosen };

    state.client?.dispose();
    state.client = undefined;
    state.channel = undefined;
    state.facts = undefined;
    state.idleText = undefined;
    state.build = undefined;
    const paths = discoverPaths({
      projectDirectory: this.options.projectDirectory,
      install: chosen.label,
      installs: installs.map((entry) => entry.root),
      installScan: false,
      cores: this.options.config.cores,
      files: this.options.config.files,
      work: this.options.config.work,
      artifacts: this.options.config.artifacts,
    });
    state.paths = paths;
    return { state, install: paths.install ?? chosen };
  }

  /** Stops one session's server, leaving the rest alone. */
  close(sessionID: string): void {
    const state = this.states.get(sessionID);
    this.clearIdle(sessionID);
    if (!state) return;
    state.client?.dispose();
    state.client = undefined;
    this.states.delete(sessionID);
  }

  /** Stops every server this plugin started. */
  disposeAll(): void {
    for (const sessionID of [...this.timers.keys()]) this.clearIdle(sessionID);
    for (const state of this.states.values()) state.client?.dispose();
    this.states.clear();
  }

  /**
   * Moves a session between a window and a machine of its own. A machine with
   * input that was never saved stops it, as a build switch does.
   */
  async useMode(sessionID: string, mode: Mode): Promise<{ state: SessionState; mode: Mode }> {
    const state = this.state(sessionID);
    const { facts } = await this.refresh(sessionID);
    if (facts.machine_open === true && facts.unsaved_changes === true) {
      throw new Error(
        `A machine is open with unsaved changes (${facts.project ?? "a project"}). ` +
          'Save it first: chimera_project { "action": "save" }, then change mode.',
      );
    }
    state.client?.dispose();
    state.client = undefined;
    state.channel = undefined;
    state.facts = undefined;
    state.idleText = undefined;
    state.build = undefined;
    state.mode = mode;
    this.clearIdle(sessionID);
    return { state, mode };
  }

  /**
   * Starts the idle clock. A child nobody has used for a while, with no machine
   * open, is stopped; one with a machine open is kept, since stopping it would
   * drop that machine, and is asked again later.
   */
  private armIdle(sessionID: string): void {
    this.clearIdle(sessionID);
    const base = this.options.config.idleMs ?? 900_000;
    const state = this.states.get(sessionID);
    // In `auto`, a window child with no machine holds the person's only pipe.
    // It lets go after two minutes, so another session can attach; a machine of
    // its own, or a pinned window, keeps the full idle.
    const polite =
      state?.mode === "auto" && state.channel === "window" && state.facts?.machine_open !== true
        ? Math.min(base, this.options.config.windowIdleMs ?? 120_000)
        : base;
    const idleMs = polite;
    if (!Number.isFinite(idleMs) || idleMs <= 0) return;
    const timer = setTimeout(() => {
      const state = this.states.get(sessionID);
      if (!state) return;
      if (state.facts?.machine_open === true) {
        this.armIdle(sessionID);
        return;
      }
      state.client?.dispose();
      state.client = undefined;
      this.clearIdle(sessionID);
    }, idleMs);
    timer.unref?.();
    this.timers.set(sessionID, timer);
  }

  private clearIdle(sessionID: string): void {
    const timer = this.timers.get(sessionID);
    if (timer) clearTimeout(timer);
    this.timers.delete(sessionID);
  }

  /** One line for the session's system context: where the machine is. */
  baton(sessionID: string): string | undefined {
    const state = this.states.get(sessionID);
    const facts = state?.facts;
    if (!state || !facts || facts.machine_open !== true) return undefined;
    const bits = [
      `Chimera: ${facts.project ?? "a project"}${facts.core ? ` (${facts.core})` : ""}`,
      state.build ? `build ${state.build}` : undefined,
      facts.frame !== undefined && facts.movie_length !== undefined
        ? `frame ${facts.frame} of ${facts.movie_length}`
        : undefined,
      facts.paused === false ? "playing" : "paused",
      facts.changes_allowed === false ? "changes refused by the window's tick box" : undefined,
      state.lastBranch ? `last branch: ${state.lastBranch}` : undefined,
      `pictures: ${shotsFolder(state)}`,
    ].filter((bit): bit is string => Boolean(bit));
    return bits.join("; ");
  }

  private async connectHeadless(state: SessionState): Promise<{ state: SessionState; client: ChimeraClient }> {
    if (!state.paths.cores) {
      throw new Error(
        "A windowless Chimera needs a Cores folder. Set the plugin's \"cores\" option to the Cores " +
          "folder inside your Chimera install.",
      );
    }
    const client = await this.spawn(state.paths, "headless", this.options.config);
    state.client = client;
    state.channel = "headless";
    state.mode = this.options.config.mode === "auto" ? "auto" : "headless";
    this.armIdle(state.sessionID);
    return { state, client };
  }

  /** The server's idle sentence, or undefined while it has a window. */
  private async probeIdle(client: ChimeraClient): Promise<string | undefined> {
    // Two sentences mean the window cannot serve this session: its server is
    // stopped, or another agent holds it. In `auto` both are a reason to take a
    // machine of our own rather than sit on a pipe someone else owns.
    const cannotServe = (text: string) =>
      text.includes(NO_WINDOW_TEXT) || text.includes(BUSY_WINDOW_TEXT);
    try {
      const answer = await client.call("status");
      if (cannotServe(answer.text)) return answer.text;
      if (answer.json && typeof answer.json === "object") return undefined;
      return undefined;
    } catch (error) {
      // A window server that is stopped answers with the sentence above; a
      // connection failure is a different thing and must not be swallowed.
      if (error instanceof Error && cannotServe(error.message)) return error.message;
      throw error;
    }
  }
}

async function defaultSpawn(
  paths: ResolvedPaths,
  mode: Exclude<Mode, "auto">,
  config: PluginConfig,
): Promise<ChimeraClient> {
  const args =
    mode === "headless"
      ? [
          "--cores",
          paths.cores ?? "",
          "--work",
          paths.work,
          ...paths.files.flatMap((folder) => ["--files", folder]),
          ...(paths.firmware ? ["--files", paths.firmware] : []),
        ]
      : [];
  return await ChimeraClient.start({
    binary: paths.binary,
    args,
    environment: config.name ? { CHIMERA_MCP_NAME: config.name } : undefined,
    log: config.log,
  });
}
