/**
 * Pieces the tools share: the namespace, the artifact writer for pictures, and
 * the small shape of a tool result.
 *
 * Nothing here sends base64 to the model. A picture from the engine is decoded,
 * written under the artifact folder, and handed back as a path plus a `file`
 * content part, so a model reads it the way it reads any other image file.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { Tool } from "@opencode/schema/tool";

import { hasParam } from "../capabilities.ts";
import type { ChimeraClient } from "../mcp/client.ts";
import { parseEntries, parseKey, renderInput, type InputLine, type MovieKey } from "../notation.ts";
import type { Sessions, SessionState, StatusFacts } from "../session.ts";
import { shotsFolder } from "../session.ts";

export const NAMESPACE = {
  name: "chimera",
  description:
    "Frame-based tool-assisted speedrun work with Chimera: look at the picture, the input and memory, " +
    "change input, run frames, compare. Works on a running Chimera window or on a machine of the agent's own.",
} as const;

/**
 * The output schema every chimera tool declares. The host refuses a result
 * that carries `output` when the tool declares no schema for it ("Tool result
 * declared output without an output schema"), and each tool's output mirrors
 * whatever the engine answered, so its shape varies by build and action.
 * The empty schema accepts any value; the text content stays the answer a
 * model reads, and `output` stays the structured facts tests and clients use.
 */
export const ANY_OUTPUT = {} as const;

export interface Shot {
  path: string;
  uri: string;
  mimeType: string;
}

/** Writes one PNG part under the session's picture folder. */
export async function writeShot(
  state: SessionState,
  frame: number,
  image: { mimeType: string; data: string },
): Promise<Shot> {
  const folder = shotsFolder(state);
  await mkdir(folder, { recursive: true });
  state.shotCount += 1;
  const file = path.join(folder, `${frame}-${state.shotCount}.png`);
  await writeFile(file, Buffer.from(image.data, "base64"));
  return { path: file, uri: pathToFileURL(file).href, mimeType: image.mimeType || "image/png" };
}

/** The result parts for a tool answer: some lines of text, and pictures as files. */
export function answer(text: string, shots: readonly Shot[] = []): Tool.Content[] {
  const parts: Tool.Content[] = [{ type: "text", text }];
  for (const shot of shots) {
    parts.push({ type: "file", uri: shot.uri, mime: shot.mimeType, name: path.basename(shot.path) });
  }
  return parts;
}

/** A readable number, or a dash, so a fact line never says "undefined". */
export function numberOrDash(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "-";
}

/** A value as a person reads it: numbers, text, or the error a watch carried. */
export function showValue(value: unknown): string {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "-";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === undefined || value === null) return "-";
  return JSON.stringify(value);
}

/** What `status` needs from this build: base names the buttons only when asked. */
export function statusArguments(client: ChimeraClient): Record<string, unknown> {
  return hasParam(client, "status", "controls") ? { controls: true } : {};
}

export interface InputSlice {
  from: number;
  count: number;
  key: MovieKey;
  lines: InputLine[];
  text: string;
}

/** Reads a range of the movie's input, asking for the lag flags the way this build spells it. */
export async function sliceInput(
  client: ChimeraClient,
  from: number,
  count: number,
  options: { all?: boolean; limit?: number } = {},
): Promise<InputSlice> {
  const wanted = clamp(count, 1, 1000, 100);
  const asked = hasParam(client, "get_input", "with_polled")
    ? { from, count: wanted, with_polled: true }
    : { from, count: wanted };
  const answer = await client.callJson<{
    key?: string;
    entries?: string[];
    polled?: (boolean | null)[];
    count?: number;
  }>("get_input", asked);
  const key = answer.key ? parseKey(answer.key) : { names: [] };
  const lines =
    answer.key && Array.isArray(answer.entries)
      ? parseEntries(from, key, answer.entries, answer.polled)
      : [];
  const text = lines.length
    ? renderInput(lines, { all: options.all === true, polled: true, limit: options.limit })
    : "(no input lines in that range)";
  // The engine answers how many lines it had, which is fewer near the end of a
  // movie; a label that said "0..5" over four lines was the request, not a fact.
  const returned = typeof answer.count === "number" ? answer.count : wanted;
  return { from, count: returned, key, lines, text };
}

/** A machine is open, or the sentence that opens one. */
export async function machineOf(
  sessions: Sessions,
  sessionID: string,
): Promise<{ state: SessionState; client: ChimeraClient; facts: StatusFacts }> {
  const { state, facts } = await sessions.refresh(sessionID);
  if (facts.machine_open !== true) {
    throw new Error(
      idlesentence(state) + ' Open one with chimera_project { "action": "open_project" } or "open_game".',
    );
  }
  const { client } = await sessions.connect(sessionID);
  return { state, client, facts };
}

export function idlesentence(state: SessionState): string {
  return (state.idleText ?? "No machine is open in Chimera").replace(/\.$/, "") + ".";
}

export interface WatchedValue {
  name: string;
  value?: unknown;
  error?: string;
  [key: string]: unknown;
}

export interface WatchChange {
  name: string;
  was: unknown;
  now: unknown;
}

/** Which watched values differ between two answers that carried them. */
export function compareWatches(
  before: readonly WatchedValue[] | undefined,
  after: readonly WatchedValue[] | undefined,
): WatchChange[] {
  if (!Array.isArray(before) || !Array.isArray(after)) return [];
  const previous = new Map(before.map((entry) => [entry.name, entry]));
  const changes: WatchChange[] = [];
  for (const entry of after) {
    const was = previous.get(entry.name);
    if (!was) continue;
    const left = JSON.stringify(was.error ?? was.value ?? null);
    const right = JSON.stringify(entry.error ?? entry.value ?? null);
    if (left !== right) changes.push({ name: entry.name, was: was.error ?? was.value, now: entry.error ?? entry.value });
  }
  return changes;
}

export function clamp(value: unknown, low: number, high: number, fallback: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(high, Math.max(low, Math.trunc(numeric)));
}
