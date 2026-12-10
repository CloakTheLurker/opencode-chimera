/**
 * One `chimera-mcp` child process, spoken to over stdio.
 *
 * The plugin owns the connection rather than registering the server in
 * opencode.jsonc, because an MCP server configured there is per directory and
 * shared by every session in it, while a Chimera machine belongs to one agent
 * at a time: the windowless server holds one machine, and opening another
 * closes the one before.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import {
  BUSY_WINDOW_TEXT,
  NO_MACHINE_TEXT,
  NO_WINDOW_TEXT,
  type JsonRpcResponse,
  type McpContent,
  type McpInitializeResult,
  type McpToolInfo,
  type McpToolResult,
} from "./protocol.ts";

/** The server answered a call as a failure; its text is the engine's own words. */
export class ChimeraToolError extends Error {
  readonly tool: string;

  constructor(tool: string, message: string) {
    super(message);
    this.name = "ChimeraToolError";
    this.tool = tool;
  }
}

/** The connection itself misbehaved: bad framing, a dead child, a timeout. */
export class ChimeraConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChimeraConnectionError";
  }
}

export interface ChimeraClientOptions {
  binary: string;
  args?: string[];
  cwd?: string;
  environment?: Record<string, string>;
  /** One line per event: what was started, and what the child printed on stderr. */
  log?: (line: string) => void;
  defaultTimeoutMs?: number;
  /** The timeout for tools that play frames or write files. */
  longTimeoutMs?: number;
}

export interface ToolCallOptions {
  timeoutMs?: number;
}

export interface ToolAnswer {
  /** The joined text parts. */
  text: string;
  /** `text` parsed as JSON when it is JSON, which every Chimera fact answer is. */
  json: unknown;
  /** PNG parts, still base64, with their media type. */
  images: { mimeType: string; data: string }[];
  raw: McpToolResult;
}

const LONG_TOOLS = new Set([
  "advance_until",
  "capture_series",
  "resume",
  "seek",
  "lua_script",
  "run_lua",
  "save_project",
  "export_movie",
  "open_game",
  "open_project",
  "create_project",
]);

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_LONG_TIMEOUT_MS = 300_000;
/** Enough of the child's stderr to say what a core said before it died. */
const STDERR_TAIL_LINES = 40;

type Pending = {
  resolve: (value: JsonRpcResponse) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export class ChimeraClient {
  readonly binary: string;
  readonly args: readonly string[];

  private readonly child: ChildProcessWithoutNullStreams;
  private readonly log: (line: string) => void;
  private readonly defaultTimeoutMs: number;
  private readonly longTimeoutMs: number;
  private readonly pending = new Map<number, Pending>();
  private readonly stderrTail: string[] = [];
  private toolList: McpToolInfo[] = [];
  private serverInfoValue: McpInitializeResult["serverInfo"];
  private instructionsValue = "";
  private buffer = "";
  private nextId = 1;
  private closed = false;

  private constructor(child: ChildProcessWithoutNullStreams, options: ChimeraClientOptions) {
    this.child = child;
    this.binary = options.binary;
    this.args = options.args ?? [];
    this.log = options.log ?? (() => {});
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.longTimeoutMs = options.longTimeoutMs ?? DEFAULT_LONG_TIMEOUT_MS;

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.read(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => this.noteStderr(chunk));
    child.on("error", (error) => {
      this.fail(`The Chimera server could not be run: ${error.message}`);
    });
    child.on("exit", (code, signal) => {
      if (this.closed) return;
      const tail = this.stderrTail.join("\n").trim();
      const how = signal === null ? "exit " + String(code) : signal;
      this.fail("The Chimera server ended (" + how + ")." + (tail ? "\n" + tail : ""));
    });
  }

  /** Starts a server and completes its handshake and tool listing. */
  static async start(options: ChimeraClientOptions): Promise<ChimeraClient> {
    const log = options.log ?? (() => {});
    log(`starting ${options.binary} ${(options.args ?? []).join(" ")}`.trim());

    const child = spawn(options.binary, options.args ?? [], {
      cwd: options.cwd,
      env: { ...process.env, ...(options.environment ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const client = new ChimeraClient(child, options);
    try {
      await client.handshake();
    } catch (error) {
      client.dispose();
      throw error;
    }
    log(
      `connected: ${client.serverInfo?.name ?? "chimera"} ${client.serverInfo?.version ?? ""}`.trim() +
        `, ${client.toolList.length} tools`,
    );
    return client;
  }

  get serverInfo(): McpInitializeResult["serverInfo"] {
    return this.serverInfoValue;
  }

  /** What the server says the method is: which tool to call first, and the file limits. */
  get instructions(): string {
    return this.instructionsValue;
  }

  /** The tools this server offers, as it listed them. */
  tools(): readonly McpToolInfo[] {
    return this.toolList;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /**
   * Calls a tool and returns its parts. A tool that answers `isError` throws
   * `ChimeraToolError` carrying the server's text unchanged: that text is the
   * engine's own wording, and a model can act on it.
   */
  async call(name: string, args: unknown = {}, options: ToolCallOptions = {}): Promise<ToolAnswer> {
    if (this.closed) throw new ChimeraConnectionError("The Chimera server has been stopped.");
    const timeoutMs =
      options.timeoutMs ?? (LONG_TOOLS.has(name) ? this.longTimeoutMs : this.defaultTimeoutMs);
    const response = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    const result = (response.result ?? {}) as McpToolResult;
    const parts: McpContent[] = Array.isArray(result.content) ? result.content : [];
    const text = parts
      .filter((part): part is { type: "text"; text: string } => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    const images = parts
      .filter(
        (part): part is { type: "image"; data: string; mimeType: string } => part.type === "image",
      )
      .map((part) => ({ mimeType: part.mimeType, data: part.data }));

    if (result.isError === true) {
      throw new ChimeraToolError(name, text || `${name} failed without a message.`);
    }

    let json: unknown = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    return { text, json, images, raw: result };
  }

  /** Calls a tool whose answer is a JSON object, and returns that object. */
  async callJson<T = Record<string, unknown>>(
    name: string,
    args: unknown = {},
    options: ToolCallOptions = {},
  ): Promise<T> {
    const answer = await this.call(name, args, options);
    if (answer.json === null || typeof answer.json !== "object") {
      throw new ChimeraToolError(name, answer.text || `${name} answered something that is not JSON.`);
    }
    return answer.json as T;
  }

  /** True when the server says it has no window or no machine: a state, not a failure. */
  isIdle(text: string): boolean {
    return (
      text.includes(NO_WINDOW_TEXT) ||
      text.includes(NO_MACHINE_TEXT) ||
      text.includes(BUSY_WINDOW_TEXT)
    );
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(new ChimeraConnectionError("The Chimera server was stopped."));
    try {
      this.child.stdin.end();
    } catch {
      /* the pipe may already be gone */
    }
    try {
      this.child.kill();
    } catch {
      /* the child may already be gone */
    }
    this.log("stopped");
  }

  private async handshake(): Promise<void> {
    const init = (await this.request(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "opencode-chimera", version: "0.1.0" },
      },
      this.defaultTimeoutMs,
    ).catch((error: Error) => {
      throw new ChimeraConnectionError(`The Chimera server refused the handshake: ${error.message}`);
    })) as JsonRpcResponse;
    const info = (init.result ?? {}) as McpInitializeResult;
    this.serverInfoValue = info.serverInfo;
    this.instructionsValue = info.instructions ?? "";
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

    const listed = (await this.request(
      "tools/list",
      {},
      this.defaultTimeoutMs,
    )) as JsonRpcResponse;
    const list = (listed.result ?? {}) as { tools?: McpToolInfo[] };
    this.toolList = list.tools ?? [];
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new ChimeraConnectionError(
            `${method} had no answer within ${Math.round(timeoutMs / 1000)} seconds.` +
              (method === "tools/call"
                ? " The server may still be playing frames; ask for a smaller range."
                : ""),
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new ChimeraConnectionError(`The Chimera server is not writable: ${String(error)}`));
      }
    });
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim()) this.handle(line);
      newline = this.buffer.indexOf("\n");
    }
  }

  private handle(line: string): void {
    let message: JsonRpcResponse & { method?: string };
    try {
      message = JSON.parse(line) as JsonRpcResponse & { method?: string };
    } catch {
      this.log(`ignored a line that is not JSON: ${line.slice(0, 200)}`);
      return;
    }
    if (typeof message.method === "string") {
      this.log(`notification ${message.method}`);
      return;
    }
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) {
      waiter.reject(new ChimeraConnectionError(`${message.error.message} (${message.error.code})`));
      return;
    }
    waiter.resolve(message);
  }

  private noteStderr(chunk: string): void {
    for (const raw of chunk.split(/\r?\n/)) {
      const line = raw.trimEnd();
      if (!line) continue;
      this.stderrTail.push(line);
      if (this.stderrTail.length > STDERR_TAIL_LINES) this.stderrTail.shift();
      this.log(`[chimera] ${line}`);
    }
  }

  private fail(message: string): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(new ChimeraConnectionError(message));
  }

  private rejectPending(error: Error): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }
}
