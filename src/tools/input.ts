/**
 * `chimera_input`: the movie's input as a thing to read and change.
 *
 * Reading returns the lines with their frames and lag marks. Writing goes
 * through the engine's own calls - `set_buttons` by name, `set_input` by line,
 * insert, delete, undo - and answers the lines the write touched, not the range
 * around them.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import type { Guard } from "../policy.ts";

import { diffInput } from "../notation.ts";
import type { Sessions } from "../session.ts";
import { ANY_OUTPUT, answer, clamp, machineOf, sliceInput } from "./shared.ts";

interface InputTool {
  action: "get" | "buttons" | "lines" | "insert" | "delete" | "undo";
  from?: number;
  count?: number;
  frame?: number;
  buttons?: Record<string, boolean>;
  axes?: Record<string, number>;
  entries?: string[];
  all?: boolean;
}

export function inputTool(sessions: Sessions, guard: Guard): Info {
  return {
    name: "input",
    output: ANY_OUTPUT,
    description:
      "The movie's input: get a range as lines with frame numbers and lag marks; press or release buttons over a range " +
      "by name; replace whole lines as get_input returns them; insert or delete frames; undo the last step. " +
      "A write answers the lines it changed.",
    input: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["get", "buttons", "lines", "insert", "delete", "undo"],
          description: "get reads; the rest write. buttons is set_buttons, lines is set_input.",
        },
        from: { type: "integer", minimum: 0, description: "get: the first frame." },
        count: { type: "integer", minimum: 1, description: "get: how many lines. Writes: how many frames a buttons write covers." },
        frame: { type: "integer", minimum: 0, description: "The first frame a write touches." },
        buttons: { type: "object", additionalProperties: { type: "boolean" }, description: "buttons: name to pressed or released." },
        axes: { type: "object", additionalProperties: { type: "integer" }, description: "buttons: axis name to value." },
        entries: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 1000, description: "lines: one line a frame, as get returns them." },
        all: { type: "boolean", description: "get: every line, not only the ones that differ from the one before." },
      },
      required: ["action"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: { pinned: false, description: "Chimera: read or edit the movie's input lines." },
    },
    async execute(rawInput, context) {
      const input = rawInput as InputTool;
      const sessionID = String(context.sessionID);
      const { client, facts } = await machineOf(sessions, sessionID);
      if (input.action !== "get") {
        await guard.edit(sessionID, "chimera_input", { action: input.action, frame: input.frame });
      }
      const length = typeof facts.movie_length === "number" ? facts.movie_length : 0;

      if (input.action === "get") {
        const from = clamp(input.from, 0, Math.max(length - 1, 0), 0);
        const slice = await sliceInput(client, from, clamp(input.count, 1, 1000, 40), {
          all: input.all === true,
        });
        return {
          output: { from: slice.from, count: slice.count, key: slice.key.names, text: slice.text },
          content: answer(`input ${slice.from}..${slice.from + slice.count - 1}:\n${slice.text}`),
        };
      }

      if (input.action === "lines") {
        if (!input.entries?.length) throw new Error("chimera_input lines needs entries: one line a frame.");
        if (input.frame === undefined) throw new Error("chimera_input lines needs the first frame.");
        const frame = clamp(input.frame, 0, Math.max(length, 0), 0);
        const before = await sliceInput(client, frame, clamp(input.entries.length, 1, 1000, 1), { all: true });
        await client.callJson("set_input", { frame, entries: input.entries.slice(0, 1000) });
        const after = await sliceInput(client, frame, clamp(input.entries.length, 1, 1000, 1), { all: true });
        const changes = diffInput(before.lines, after.lines);
        return {
          output: { frame, written: input.entries.length, changes },
          content: answer(
            `wrote ${input.entries.length} line(s) from frame ${frame}; ${changes.length} differ from what was there\n` +
              changes
                .slice(0, 20)
                .map((change) => `  ${change.frame}  ${change.was} -> ${change.now}`)
                .join("\n"),
          ),
        };
      }

      if (input.action === "undo") {
        const undone = await client.callJson("undo");
        const after = await client.callJson<Record<string, unknown>>("status");
        return {
          output: { undone, frame: after.frame },
          content: answer(`undid the last step; the machine is on frame ${String(after.frame ?? "?")}`),
        };
      }

      // A write may start at the end or past it: the engine adds frames, up to
      // 100000 past the end. Clamping to the last frame quietly dropped the write
      // onto the frame before it, which is how a 4-frame movie grew to 7 instead
      // of 8.
      const frame = clamp(input.frame, 0, length + 100_000, 0);
      const count = clamp(input.count, 1, 10000, 1);
      const span = Math.min(count + 8, Math.max(length - frame, 1));
      const before = await sliceInput(client, frame, span, { all: true });

      if (input.action === "insert") {
        await client.callJson("insert_frames", { frame, count });
      } else if (input.action === "delete") {
        await client.callJson("delete_frames", { frame, count });
      } else {
        await client.callJson("set_buttons", {
          frame,
          count,
          ...(input.buttons ? { buttons: input.buttons } : {}),
          ...(input.axes ? { axes: input.axes } : {}),
        });
      }

      const after = await client.callJson<Record<string, unknown>>("status");
      const afterLength = typeof after.movie_length === "number" ? after.movie_length : length;
      const afterSlice = await sliceInput(client, frame, Math.min(span, Math.max(afterLength - frame, 1)), {
        all: true,
      });
      const changes = diffInput(before.lines, afterSlice.lines);
      const summary =
        input.action === "insert"
          ? `inserted ${count} frame(s) at ${frame}; the movie is ${afterLength} frames`
          : input.action === "delete"
            ? `deleted ${count} frame(s) at ${frame}; the movie is ${afterLength} frames`
            : `set buttons over ${count} frame(s) at ${frame}; ${changes.length} line(s) changed`;

      return {
        output: { frame, count, movie_length: afterLength, changes },
        content: answer(
          `${summary}\n` +
            changes
              .slice(0, 20)
              .map((change) => `  ${change.frame}  ${change.was} -> ${change.now}`)
              .join("\n"),
        ),
      };
    },
  };
}
