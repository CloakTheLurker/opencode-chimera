/**
 * `chimera_try`: one experiment, one call.
 *
 * Press or set input, run frames, and answer what moved: the watched values
 * that changed, the input lines the edit touched (not the range around them),
 * and optionally a picture and a branch. That is one turn of the loop a TAS
 * agent actually runs, instead of five separate calls it has to plan.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import type { Guard } from "../policy.ts";

import { diffInput } from "../notation.ts";
import type { Sessions } from "../session.ts";
import {
  ANY_OUTPUT,
  answer,
  clamp,
  compareWatches,
  machineOf,
  numberOrDash,
  showValue,
  sliceInput,
  statusArguments,
  writeShot,
  type Shot,
  type WatchedValue,
} from "./shared.ts";

interface PressSpec {
  buttons: string[];
  frame?: number;
  after?: number;
  hold?: number;
}

interface UntilSpec {
  domain?: string;
  address?: number;
  property?: string;
  type?: string;
  big_endian?: boolean;
  op: string;
  value?: number;
  max_frames?: number;
}

interface WatchSpec {
  name?: string;
  domain?: string;
  address?: number;
  property?: string;
  type?: string;
  big_endian?: boolean;
}

interface TryInput {
  frame?: number;
  extend?: boolean;
  press?: PressSpec[];
  set?: {
    frame: number;
    count?: number;
    buttons?: Record<string, boolean>;
    axes?: Record<string, number>;
  };
  advance?: { frames?: number; until?: UntilSpec };
  watch?: WatchSpec[];
  branch?: { note?: string };
  images?: number;
  scale?: number;
  input?: boolean;
}

export function tryTool(sessions: Sessions, guard: Guard): Info {
  return {
    name: "try",
    output: ANY_OUTPUT,
    description:
      "One experiment on the machine: optionally seek to a frame, press buttons over spans or set them over a range, " +
      "advance N frames or until a value meets a condition, then answer which watched values changed, the input lines " +
      "the edit touched, and optionally a picture and a branch. This writes the movie; chimera_probe does not. " +
      "Give at least one of set, press or advance.",
    input: {
      type: "object",
      properties: {
        frame: { type: "integer", minimum: 0, description: "Seek here before editing. The frame the machine is on when left out." },
        extend: {
          type: "boolean",
          description:
            "Allow going past the movie's end: empty frames are added to reach it, in one undo step.",
        },
        press: {
          type: "array",
          maxItems: 200,
          description: "Buttons pressed over spans, as press_buttons takes them.",
          items: {
            type: "object",
            properties: {
              buttons: { type: "array", items: { type: "string" }, minItems: 1 },
              frame: { type: "integer", minimum: 0, description: "The frame it starts on." },
              after: { type: "integer", minimum: 0, description: "Or: this many frames after the frame the machine is on." },
              hold: { type: "integer", minimum: 1, maximum: 10000, description: "Frames held. 6 when left out." },
            },
            required: ["buttons"],
            additionalProperties: false,
          },
        },
        set: {
          type: "object",
          description: "Buttons and axes over a range of frames, as set_buttons takes them.",
          properties: {
            frame: { type: "integer", minimum: 0 },
            count: { type: "integer", minimum: 1, maximum: 10000 },
            buttons: { type: "object", additionalProperties: { type: "boolean" } },
            axes: { type: "object", additionalProperties: { type: "integer" } },
          },
          required: ["frame"],
          additionalProperties: false,
        },
        advance: {
          type: "object",
          description: "Frames to play, or a value to play until.",
          properties: {
            frames: { type: "integer", minimum: 1, maximum: 100000 },
            until: {
              type: "object",
              properties: {
                domain: { type: "string" },
                address: { type: "integer", minimum: 0 },
                property: { type: "string" },
                type: { type: "string", enum: ["u8", "s8", "u16", "s16", "u32", "s32"] },
                big_endian: { type: "boolean" },
                op: {
                  type: "string",
                  enum: ["equal", "not_equal", "greater", "greater_or_equal", "less", "less_or_equal", "changed"],
                },
                value: { type: "number" },
                max_frames: { type: "integer", minimum: 1, maximum: 100000 },
              },
              required: ["op"],
              additionalProperties: false,
            },
          },
          additionalProperties: false,
        },
        watch: {
          type: "array",
          maxItems: 32,
          description: "Values to watch from now on, replacing the list before. Their values come back in this answer.",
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
        branch: { type: "object", description: "Save a branch after the run.", properties: { note: { type: "string" } }, additionalProperties: false },
        images: { type: "integer", minimum: 0, maximum: 2, description: "Pictures: 1 the end frame (the default is 0, no picture), 2 the start and the end." },
        scale: { type: "integer", minimum: 32, maximum: 4096 },
        input: { type: "boolean", description: "Report the input lines the edit changed. true when left out." },
      },
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: {
        pinned: true,
        description: "Chimera: change input, run frames, see what moved. One call is one experiment.",
      },
    },
    async execute(rawInput, context) {
      const input = rawInput as TryInput;
      const sessionID = String(context.sessionID);

      if (!input.press?.length && !input.set && !input.advance) {
        throw new Error("chimera_try needs at least one of set, press or advance.");
      }

      const { state, client, facts } = await machineOf(sessions, sessionID);
      await guard.edit(sessionID, "chimera_try", { project: facts.project, frame: facts.frame });
      let length = typeof facts.movie_length === "number" ? facts.movie_length : 0;
      const startedAt = typeof facts.frame === "number" ? facts.frame : 0;
      const baseFrame = input.frame ?? startedAt;

      // Measured on 1.0.0 and 1.7.0: a fresh game has a movie of no frames, and
      // press_buttons refuses with "'frame' must be between 0 and the movie's
      // length". seek's own extend refuses too on such a movie, while
      // insert_frames appends at the end, so grow it first that way.
      const pressSpans = (input.press ?? []).map((press) => {
        const start = press.frame ?? baseFrame;
        return start + (press.hold ?? 6) + (press.after ?? 0);
      });
      const setEnd = input.set ? input.set.frame + (input.set.count ?? 1) : 0;
      const advanceEnd = input.advance?.frames ? baseFrame + input.advance.frames : 0;
      const seekEnd = input.frame !== undefined && input.extend === true ? input.frame + 1 : 0;
      const needed = Math.max(baseFrame + 1, setEnd, advanceEnd, seekEnd, ...pressSpans);
      if (needed > length) {
        if (input.extend !== true) {
          throw new Error(
            `The movie has ${length === 0 ? "no frames" : `${length} frame${length === 1 ? "" : "s"}`} ` +
              `and this experiment needs ${needed}. Pass extend: true to add empty frames, ` +
              "or work inside the movie.",
          );
        }
        await client.callJson("insert_frames", { frame: length, count: needed - length });
        length = needed;
      }

      if (input.frame !== undefined) {
        const target = clamp(input.frame, 0, Math.max(length - 1, 0), startedAt);
        await client.callJson("seek", { frame: target });
      }

      // The window the answer reports: the range the edit can touch, read
      // before it is changed, so the diff is the edit's own effect.
      const holds = (input.press ?? []).map((press) => (press.hold ?? 6) + (press.after ?? 0));
      const span = clamp(Math.max(input.set?.count ?? 0, ...holds, 8) + 6, 1, 300, 20);
      const from = Math.max(0, baseFrame - 2);
      const count = clamp(Math.min(length - from, span), 1, 1000, 1);
      const wantsInput = input.input !== false;
      const before = wantsInput ? await sliceInput(client, from, count) : undefined;

      let beforeWatches: WatchedValue[] | undefined = Array.isArray(facts.watches)
        ? (facts.watches as WatchedValue[])
        : undefined;
      if (input.watch) {
        const watched = await client.callJson<{ watches?: WatchedValue[] }>("watch", { watches: input.watch });
        beforeWatches = watched.watches;
      }

      if (input.set) {
        await client.callJson("set_buttons", {
          frame: input.set.frame,
          count: input.set.count ?? 1,
          ...(input.set.buttons ? { buttons: input.set.buttons } : {}),
          ...(input.set.axes ? { axes: input.set.axes } : {}),
        });
      }
      if (input.press?.length) {
        await client.callJson("press_buttons", {
          presses: input.press.map((press) => ({
            buttons: press.buttons,
            ...(press.frame !== undefined ? { frame: press.frame } : {}),
            ...(press.after !== undefined ? { after: press.after } : {}),
            hold: press.hold ?? 6,
          })),
        });
      }

      let endedAt = baseFrame;
      if (input.advance?.until) {
        const until = input.advance.until;
        const answerUntil = await client.callJson<{ frame?: number }>("advance_until", until);
        endedAt = typeof answerUntil.frame === "number" ? answerUntil.frame : endedAt;
      } else if (input.advance?.frames) {
        const target = baseFrame + clamp(input.advance.frames, 1, 100000, 1);
        // The growth above already made the movie long enough when extend was
        // asked for; anything past it is clamped to its last frame.
        const allowed = Math.max(length - 1, 0);
        const where = Math.min(target, allowed);
        if (where > baseFrame) {
          await client.callJson("seek", { frame: where });
          endedAt = where;
        }
      }

      const afterFacts = await client.callJson<Record<string, unknown>>("status", statusArguments(client));
      const afterWatches = Array.isArray(afterFacts.watches) ? (afterFacts.watches as WatchedValue[]) : undefined;
      const changed = compareWatches(beforeWatches, afterWatches);
      const frameNow = typeof afterFacts.frame === "number" ? afterFacts.frame : endedAt;

      const after = wantsInput ? await sliceInput(client, from, count) : undefined;
      const edits = before && after ? diffInput(before.lines, after.lines) : [];

      let branch: { number?: number; note?: string } | undefined;
      if (input.branch) {
        const saved = await client.callJson<{ number?: number }>("save_branch", {
          ...(input.branch.note ? { note: input.branch.note } : {}),
        });
        branch = { number: saved.number, note: input.branch.note };
        state.lastBranch = input.branch.note ?? (saved.number !== undefined ? `#${saved.number}` : undefined);
      }

      const shots: Shot[] = [];
      if (clamp(input.images, 0, 1, 0) === 1) {
        const scale = clamp(input.scale, 32, 4096, 640);
        const endShot = await client.call("screenshot", { max_width: scale });
        if (endShot.images[0]) shots.push(await writeShot(state, frameNow, endShot.images[0]));
      }

      const lines = [
        `tried from frame ${baseFrame} to ${numberOrDash(frameNow)} of ${numberOrDash(length)}; ` +
          `${edits.length} input line${edits.length === 1 ? "" : "s"} changed`,
        changed.length
          ? `changed: ${changed
              .map((change) => `${change.name} ${showValue(change.was)} -> ${showValue(change.now)}`)
              .join(", ")}`
          : afterWatches?.length
            ? `no watched value changed (${afterWatches
                .map((entry) => `${entry.name}=${showValue(entry.error ?? entry.value)}`)
                .join(", ")})`
            : "no values are watched; give watch to see what moves",
        edits.length
          ? edits
              .slice(0, 20)
              .map((edit) => `  ${edit.frame}  ${edit.was} -> ${edit.now}`)
              .join("\n")
          : "",
        shots.length
          ? shots.map((shot) => `picture ${shot.path}`).join("\n")
          : "no picture (images: 0)",
        branch ? `branch ${branch.number ?? "?"}${branch.note ? ` (${branch.note})` : ""}` : "",
      ].filter(Boolean);

      return {
        output: {
          from: baseFrame,
          to: frameNow,
          movie_length: length,
          changes: changed,
          watches: afterWatches ?? [],
          input: { from, count, changes: edits },
          picture: shots.map((shot) => shot.path),
          branch,
        },
        content: answer(lines.join("\n"), shots),
      };
    },
  };
}
