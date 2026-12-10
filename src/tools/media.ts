/**
 * `chimera_media`: pictures of a run, as files, without their bytes in the
 * model's context.
 *
 * `capture_series` writes a PNG a frame when it is given a folder, and a
 * windowless engine writes only inside its work folder (measured on 1.7.1:
 * the shots folder is refused by name). So the capture goes to
 * `work/shots/<session>` and the pictures are then moved into the session's
 * shots folder, where `look` puts its own, and reported from there.
 */

import { mkdir, readdir, rename } from "node:fs/promises";
import path from "node:path";

import type { Info } from "@opencode/plugin/promise/tool";

import type { Guard } from "../policy.ts";

import { shotsFolder, type Sessions } from "../session.ts";
import { ANY_OUTPUT, answer, clamp, machineOf, writeShot, type Shot } from "./shared.ts";

interface MediaTool {
  every: number;
  count: number;
  first?: number;
  unit?: "frames" | "seconds";
  scale?: number;
  name?: string;
}

interface PictureFacts {
  frame?: number;
  blank?: boolean;
  dominant_colour?: string;
  coverage?: number;
  file?: string;
}

export function mediaTool(sessions: Sessions, guard: Guard): Info {
  return {
    name: "media",
    output: ANY_OUTPUT,
    description:
      "Pictures on a schedule of the machine's own frames: plays the movie, takes 'count' pictures every 'every' frames " +
      "(or seconds), writes each as a PNG in the session's shots folder, and answers each one's frame, whether it is " +
      "blank, and its path. Use it to see a run instead of many single screenshots.",
    input: {
      type: "object",
      properties: {
        every: { type: "number", exclusiveMinimum: 0, description: "Frames (or seconds) between pictures." },
        count: { type: "integer", minimum: 1, maximum: 50 },
        first: { type: "number", minimum: 0, description: "Frames before the first picture. 'every' when left out; 0 takes the current frame." },
        unit: { type: "string", enum: ["frames", "seconds"], description: "frames when left out." },
        scale: { type: "integer", minimum: 32, maximum: 4096, description: "The widest picture, in pixels. 320 when left out." },
        name: { type: "string", description: "The files' names: {n} is the picture's number, {frame} its frame." },
      },
      required: ["every", "count"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: { pinned: false, description: "Chimera: a filmstrip of pictures written to files." },
    },
    async execute(rawInput, context) {
      const input = rawInput as MediaTool;
      const sessionID = String(context.sessionID);
      const { state, client } = await machineOf(sessions, sessionID);
      await guard.edit(sessionID, "chimera_media", { count: input.count, every: input.every });
      const folder = shotsFolder(state);
      const captureFolder = path.join(state.paths.work, "shots", path.basename(folder));
      await mkdir(captureFolder, { recursive: true }); // the engine writes into the folder, it does not create it

      const result = await client.call("capture_series", {
        every: input.every,
        count: clamp(input.count, 1, 50, 8),
        ...(input.first !== undefined ? { first: input.first } : {}),
        ...(input.unit ? { unit: input.unit } : {}),
        max_width: clamp(input.scale, 32, 4096, 320),
        folder: captureFolder,
        images: false,
        ...(input.name ? { name: input.name } : {}),
      });
      const facts = (result.json && typeof result.json === "object" ? result.json : {}) as {
        pictures?: PictureFacts[];
        frames?: number[];
        folder?: string;
      };

      // The engine writes the files when it is given a folder; a picture it also
      // sent is kept the same way, so a build that ignores 'images' still leaves
      // files behind.
      const shots: Shot[] = [];
      for (const image of result.images) {
        shots.push(await writeShot(state, state.facts?.frame ?? 0, image));
      }

      // The engine wrote inside the work folder; move its PNGs beside the
      // ones `look` writes, and point the reported paths at their new home.
      const moved = await moveCaptures(captureFolder, folder);
      for (const picture of Array.isArray(facts.pictures) ? facts.pictures : []) {
        const entry = picture as PictureFacts;
        if (entry.file) {
          const dest = moved.get(path.basename(entry.file));
          if (dest) entry.file = dest;
        }
      }

      const pictures = Array.isArray(facts.pictures) ? facts.pictures : [];
      // A build that answers only frames says as much as it can; one that also
      // says whether each is blank is kept, since that is what saves a read.
      const named =
        pictures.length > 0
          ? pictures
          : Array.isArray(facts.frames)
            ? facts.frames.map((frame) => ({ frame }))
            : [];

      const summary = named.length
        ? named
            .map((picture) => {
              const entry = picture as PictureFacts;
              const file = entry.file ? `  ${entry.file}` : "";
              return `  frame ${entry.frame ?? "?"}${entry.blank ? " BLANK" : ""}${file}`;
            })
            .join("\n")
        : JSON.stringify(facts).slice(0, 1500);

      return {
        output: { ...facts, folder },
        content: answer(`pictures in ${folder}:\n${summary}`, shots),
      };
    },
  };
}

/** Moves every PNG the engine captured into the shots folder; by file name, where it landed. */
async function moveCaptures(from: string, to: string): Promise<Map<string, string>> {
  const moved = new Map<string, string>();
  let names: string[];
  try {
    names = await readdir(from);
  } catch {
    return moved; // the build wrote no files (or sent them inline instead)
  }
  await mkdir(to, { recursive: true });
  for (const name of names) {
    if (!name.toLowerCase().endsWith(".png")) continue;
    const dest = path.join(to, name);
    try {
      await rename(path.join(from, name), dest);
      moved.set(name, dest);
    } catch {
      // A build may report files it did not write where the plugin can see; leave those be.
    }
  }
  return moved;
}
