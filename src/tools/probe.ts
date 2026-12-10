/**
 * `chimera_probe`: try input without touching the movie.
 *
 * This is base Chimera's `try_input`: play some frames with input given here,
 * read values after them, and put the machine back exactly where it was. The
 * movie, its length and its saved states are untouched. The CSX fork has no
 * such tool; there, `chimera_try` writes the movie instead, and a branch is the
 * way back.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import { missingTools } from "../capabilities.ts";
import type { Sessions } from "../session.ts";
import {
  ANY_OUTPUT,
  answer,
  clamp,
  idlesentence,
  showValue,
  statusArguments,
  writeShot,
  type Shot,
} from "./shared.ts";

interface ProbeTool {
  frames: number;
  entries?: string[];
  buttons?: string[];
  axes?: Record<string, number>;
  read?: {
    name?: string;
    domain?: string;
    address?: number;
    property?: string;
    type?: string;
    big_endian?: boolean;
  }[];
  each_frame?: boolean;
  picture?: boolean;
  scale?: number;
}

export function probeTool(sessions: Sessions): Info {
  return {
    name: "probe",
    output: ANY_OUTPUT,
    description:
      "Try input without changing the movie: play 'frames' frames from here with buttons held or entry lines given, " +
      "read the values asked for, and put the machine back exactly where it was. Base Chimera only: the CSX fork " +
      "has no try_input, and there chimera_try writes the movie instead.",
    input: {
      type: "object",
      properties: {
        frames: { type: "integer", minimum: 1, maximum: 100000, description: "How many frames to play." },
        entries: { type: "array", items: { type: "string" }, maxItems: 1000, description: "One input line a frame; the last is held for the rest." },
        buttons: { type: "array", items: { type: "string" }, description: "Buttons held every frame." },
        axes: { type: "object", additionalProperties: { type: "integer" } },
        read: {
          type: "array",
          maxItems: 32,
          description: "Values to read after the last frame, as watch names them.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              domain: { type: "string" },
              address: { type: "integer", minimum: 0 },
              property: { type: "string" },
              type: { type: "string", enum: ["u8", "s8", "u16", "s16", "u32", "s32"] },
              big_endian: { type: "boolean" },
            },
            additionalProperties: false,
          },
        },
        each_frame: { type: "boolean", description: "Read after every frame, not only the last." },
        picture: { type: "boolean", description: "Include the last frame's picture, written to a file." },
        scale: { type: "integer", minimum: 32, maximum: 4096 },
      },
      required: ["frames"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: { pinned: false, description: "Chimera: try input without changing the movie (base build)." },
    },
    async execute(rawInput, context) {
      const input = rawInput as ProbeTool;
      const sessionID = String(context.sessionID);
      // What this build offers comes first: a session on the fork is told the
      // tool does not exist before it is told no machine is open.
      const { state, client } = await sessions.connect(sessionID);
      const missing = missingTools(client, ["try_input"]);
      if (missing.length > 0) {
        throw new Error(
          `${state.build ?? "This Chimera"} has no try_input, so it cannot probe without changing the movie. ` +
            'Use chimera_try, which writes the input, and chimera_branch to keep or undo it.',
        );
      }
      const { facts: before } = await sessions.refresh(sessionID);
      if (before.machine_open !== true) {
        throw new Error(
          idlesentence(state) + ' Open one with chimera_project { "action": "open_project" } or "open_game".',
        );
      }

      const result = await client.call("try_input", {
        frames: clamp(input.frames, 1, 100000, 1),
        ...(input.entries ? { entries: input.entries } : {}),
        ...(input.buttons ? { buttons: input.buttons } : {}),
        ...(input.axes ? { axes: input.axes } : {}),
        ...(input.read ? { read: input.read } : {}),
        ...(input.each_frame ? { each_frame: true } : {}),
        ...(input.picture ? { picture: true } : {}),
        ...(input.scale !== undefined ? { max_width: clamp(input.scale, 32, 4096, 320) } : {}),
      });

      const facts = (result.json && typeof result.json === "object" ? result.json : {}) as Record<string, unknown>;
      const shots: Shot[] = [];
      if (result.images[0]) shots.push(await writeShot(state, Number(facts.frame ?? 0), result.images[0]));

      const values = Array.isArray(facts.read) ? (facts.read as Record<string, unknown>[]) : [];
      const after = await client.callJson<Record<string, unknown>>("status", statusArguments(client));
      const lines = [
        `tried ${input.frames} frame(s) without touching the movie; the machine is still on frame ` +
          `${showValue(after.frame)}`,
        values.length
          ? values.map((entry) => `  ${showValue(entry.name)} = ${showValue(entry.error ?? entry.value)}`).join("\n")
          : "",
        shots.length ? `picture ${shots[0]!.path}` : "",
      ].filter(Boolean);

      return {
        output: facts,
        content: answer(lines.join("\n"), shots),
      };
    },
  };
}
