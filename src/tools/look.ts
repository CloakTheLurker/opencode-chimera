/**
 * `chimera_look`: one iteration's eyes, in one call.
 *
 * A look that took four calls by hand - status, get_input, controls, screenshot
 * - is one answer here: the frame, the input around it with lag frames marked,
 * and one picture written to a file. The picture's path is what a model reads;
 * its bytes never enter the context.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import { parseEntries, parseKey, renderInput, type MovieKey } from "../notation.ts";
import { hasParam } from "../capabilities.ts";
import type { Sessions } from "../session.ts";
import { ANY_OUTPUT, answer, clamp, numberOrDash, writeShot, type Shot } from "./shared.ts";

interface LookInput {
  before?: number;
  after?: number;
  /** 1 (the default) writes one picture; 0 skips it and costs nothing. */
  images?: number;
  /** The widest picture wanted, in pixels. 640 when left out. */
  scale?: number;
  /** Show every line of the range, not only the lines that differ. */
  all?: boolean;
  /**
   * `game` (the usual) or `with_lua`: the picture as the window shows it, with
   * everything Lua draws. Only the window has that picture.
   */
  layers?: "game" | "with_lua";
}

interface ScreenshotFacts {
  frame?: number;
  width?: number;
  height?: number;
  blank?: boolean;
  dominant_colour?: string;
  coverage?: number;
}

export function lookTool(sessions: Sessions): Info {
  return {
    name: "look",
    output: ANY_OUTPUT,
    description:
      "One look at the machine: the frame, the input around it as lines with frame numbers and lag frames " +
      "marked, and one picture written to a file whose path the answer gives. Cheaper than asking status, " +
      "get_input and screenshot separately, and the picture is a file you can read.",
    input: {
      type: "object",
      properties: {
        before: {
          type: "integer",
          minimum: 0,
          maximum: 500,
          description: "Frames of input before the current one. 12 when left out.",
        },
        after: {
          type: "integer",
          minimum: 0,
          maximum: 200,
          description: "Frames after it. 4 when left out.",
        },
        images: {
          type: "integer",
          minimum: 0,
          maximum: 1,
          description: "1 writes the picture (the default), 0 skips it.",
        },
        scale: {
          type: "integer",
          minimum: 32,
          maximum: 4096,
          description: "The widest picture, in pixels. 640 when left out.",
        },
        all: {
          type: "boolean",
          description: "Write every input line, not only those that differ from the one before.",
        },
        layers: {
          type: "string",
          enum: ["game", "with_lua"],
          description:
            "with_lua: the picture as the window shows it, with everything Lua draws and its padding. " +
            "Needs the window; the game's own picture when left out.",
        },
      },
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: {
        pinned: true,
        description: "Chimera: the frame, the input around it, and a picture file. One look, one call.",
      },
    },
    async execute(rawInput, context) {
      const input = rawInput as LookInput;
      const sessionID = String(context.sessionID);
      const before = clamp(input.before, 0, 500, 12);
      const after = clamp(input.after, 0, 200, 4);
      const wantPicture = clamp(input.images, 0, 1, 1) === 1;
      const scale = clamp(input.scale, 32, 4096, 640);

      const { state, facts } = await sessions.refresh(sessionID);
      const { client } = await sessions.connect(sessionID);

      if (facts.machine_open !== true) {
        throw new Error(
          (state.idleText ?? "No machine is open in Chimera").replace(/\.$/, "") +
            '. Open a project first: chimera_raw with tool "open_project".',
        );
      }

      const frame = typeof facts.frame === "number" ? facts.frame : 0;
      const length = typeof facts.movie_length === "number" ? facts.movie_length : 0;
      const from = Math.max(0, frame - before);
      const last = Math.min(Math.max(frame + after, from), Math.max(length - 1, from));
      const count = clamp(last - from + 1, 1, 1000, 1);

      const movieInput = await client.callJson<{
        key?: string;
        entries?: string[];
        polled?: (boolean | null)[];
      }>("get_input", { from, count });

      let key: MovieKey = { names: [] };
      let inputText = "(the movie has no input lines yet)";
      if (movieInput.key && Array.isArray(movieInput.entries) && movieInput.entries.length > 0) {
        key = parseKey(movieInput.key);
        const lines = parseEntries(from, key, movieInput.entries, movieInput.polled);
        inputText = renderInput(lines, { all: input.all === true, polled: true });
      }

      let shot: Shot | undefined;
      let pictureFacts: ScreenshotFacts | undefined;
      const layers = input.layers === "with_lua" ? "with_lua" : undefined;
      if (layers && !hasParam(client, "screenshot", "layers")) {
        throw new Error(
          `${state.build ?? "This Chimera"} cannot show the Lua layer: its screenshot takes no layers. ` +
            "That picture needs a window with the server started.",
        );
      }
      if (wantPicture) {
        const answerShot = await client.call("screenshot", {
          max_width: scale,
          ...(layers ? { layers } : {}),
        });
        const image = answerShot.images[0];
        if (image) shot = await writeShot(state, frame, image);
        if (answerShot.json && typeof answerShot.json === "object") {
          pictureFacts = answerShot.json as ScreenshotFacts;
        }
      }

      const header =
        `${facts.project ?? "a project"}${facts.core ? ` (${facts.core})` : ""}: ` +
        `frame ${numberOrDash(frame)} of ${numberOrDash(length)}, ` +
        `${facts.paused === false ? "playing" : "paused"}, ` +
        `changes ${facts.changes_allowed === false ? "REFUSED" : "allowed"}` +
        (facts.changes_allowed === false ? " by the window's tick box" : "");
      const pictureLine = pictureFacts
        ? `picture ${numberOrDash(pictureFacts.width)}x${numberOrDash(pictureFacts.height)}` +
          `${pictureFacts.blank ? ", BLANK" : ""}${shot ? ` at ${shot.path}` : ""}`
        : "no picture (images: 0)";

      const text = [header, `input ${from}..${from + count - 1}:`, inputText, pictureLine].join("\n");

      return {
        output: {
          project: facts.project,
          core: facts.core,
          frame,
          movie_length: length,
          paused: facts.paused !== false,
          changes_allowed: facts.changes_allowed !== false,
          input: { from, count, key: key.names, text: inputText },
          picture: pictureFacts ? { ...pictureFacts, path: shot?.path } : { skipped: true },
        },
        content: answer(text, shot ? [shot] : []),
      };
    },
  };
}
