/**
 * The slice of MCP this plugin speaks: newline-delimited JSON-RPC over the
 * child's standard input and output, the initialize handshake, tools/list, and
 * tools/call with text, image and error content.
 *
 * Chimera answers one JSON object a line and keeps standard output for the
 * protocol alone; a core's own printing goes to standard error.
 */

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorBody {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: JsonRpcErrorBody;
}

export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: string; [key: string]: unknown };

export interface McpToolResult {
  content?: McpContent[];
  isError?: boolean;
  structuredContent?: unknown;
}

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities?: Record<string, unknown>;
  serverInfo?: { name?: string; title?: string; version?: string };
  /** Chimera puts the method for the model here: what to call first, and the file limits. */
  instructions?: string;
}

/** The one answer a windowless server gives when no machine is open. */
export const NO_MACHINE_TEXT = "No project is open in Chimera";

/** What a window-attach server says when the window's server is stopped. */
export const NO_WINDOW_TEXT = "Chimera's MCP server is not started";

/** What it says when another agent already holds the window: one at a time. */
export const BUSY_WINDOW_TEXT = "another agent is already connected";
