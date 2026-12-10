/**
 * `chimera_project`: the machine itself - what cores exist, opening a game or a
 * project, saving, exporting a movie, closing.
 *
 * Every path is checked against what the server was started with before it is
 * sent: a windowless server refuses anything else, and a refusal made here can
 * say which folder to use.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Info } from "@opencode/plugin/promise/tool";

import { matchFirmware, type FirmwareDecl } from "../firmware.ts";
import type { Guard } from "../policy.ts";
import { listZipEntries, unzipEntry } from "../zip.ts";

import { hasTool } from "../capabilities.ts";
import type { ChimeraClient } from "../mcp/client.ts";
import { guardPath, serverRoots } from "../paths.ts";
import type { PluginConfig, Sessions } from "../session.ts";
import { ANY_OUTPUT, answer } from "./shared.ts";

/** A path as this session may use it: checked where the engine checks, passed where it does not. */
type Allow = (file: string) => string;

interface ProjectTool {
  action:
    | "list_cores"
    | "describe_core"
    | "open_project"
    | "open_game"
    | "create"
    | "save"
    | "export"
    | "close";
  core?: string;
  system?: string;
  game?: string | string[];
  files?: Record<string, string[]>;
  settings?: Record<string, unknown>;
  firmware?: Record<string, string>;
  path?: string;
  alias?: string;
  overwrite?: boolean;
  discard_unsaved?: boolean;
}

export function projectTool(sessions: Sessions, config: PluginConfig, guard: Guard): Info {
  return {
    name: "project",
    output: ANY_OUTPUT,
    description:
      "The machine behind the movie: list the cores and what one declares, open a project (.chimeraProject) or a game " +
      "by core and file, create a project, save it, export the movie, close it. Paths must be inside the folders the " +
      "server may read; the answer says which when one is refused. A .zip no slot takes is unpacked into the work " +
      "folder and the entry a slot takes is opened instead; firmware a core declares is matched by SHA1 in the " +
      "build's Firmware folder when not mapped by hand. In a window, the person opens the project " +
      "(File > Open) or the agent makes one with create; open_project, open_game and export are the windowless " +
      "machine's.",
    input: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list_cores", "describe_core", "open_project", "open_game", "create", "save", "export", "close"],
        },
        core: { type: "string", description: "open_game, create: a core's name or file, from list_cores." },
        system: { type: "string", description: "A machine, for a core that is several." },
        game: {
          type: ["string", "array"],
          items: { type: "string" },
          description:
            "open_game: the game's file, or files, each put in the slot that takes its kind, as describe_core names the slots.",
        },
        files: {
          type: "object",
          additionalProperties: { type: "array", items: { type: "string" } },
          description: "open_game: files by slot, as describe_core names the slots.",
        },
        settings: { type: "object", additionalProperties: true },
        firmware: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "open_game: firmware id to file, as describe_core lists them.",
        },
        path: {
          type: "string",
          description:
            "open_project, save, export: the file. An absolute path, or one inside a folder the server may use.",
        },
        alias: { type: "string", description: "A name from the plugin's projects option, in place of path." },
        overwrite: { type: "boolean", description: "save, export: replace a file that is already there." },
        discard_unsaved: { type: "boolean", description: "Drop input that was never saved." },
      },
      required: ["action"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: { pinned: false, description: "Chimera: cores, opening, saving, exporting, closing." },
    },
    async execute(rawInput, context) {
      const input = rawInput as ProjectTool;
      const sessionID = String(context.sessionID);
      if (input.action !== "list_cores" && input.action !== "describe_core") {
        await guard.edit(sessionID, "chimera_project", { action: input.action });
      }
      const { state, client } = await sessions.connect(sessionID);
      // Measured in a live window: open_project, open_game and export_movie are
      // in chimera-mcp's list but the window refuses them (-32602). Say what a
      // window does instead, before spending the call on the refusal.
      if (
        state.channel === "window" &&
        (input.action === "open_project" || input.action === "open_game" || input.action === "export")
      ) {
        throw new Error(
          `A window opens its own projects: use File > Open in Chimera, or make one with ` +
            'chimera_project { "action": "create" }. ' +
            `${input.action === "export" ? "export_movie" : input.action} is the windowless machine's; ` +
            'for it, say so and switch with chimera_mode { "mode": "headless" }.',
        );
      }
      // A window has no folders of its own to stay inside: the person's Chimera
      // reaches whatever they can. Only the windowless server limits paths, so
      // only there is the path checked in front of it.
      const roots = [...serverRoots(state.paths), state.paths.artifacts];
      const writable = [state.paths.work, state.paths.artifacts];
      const allow = (among: readonly string[]): Allow => (file) =>
        state.channel === "window" ? file : guardPath(file, among);
      const readable = allow(roots);
      const writablePath = allow(writable);

      switch (input.action) {
        case "list_cores": {
          const cores = await client.callJson<Record<string, unknown>>("list_cores");
          return { output: cores, content: answer(renderCores(cores)) };
        }

        case "describe_core": {
          if (!input.core) throw new Error("describe_core needs a core, from list_cores.");
          const described = await client.callJson("describe_core", { core: input.core });
          return {
            output: described,
            content: answer(JSON.stringify(described, null, 1).slice(0, 4000)),
          };
        }

        case "open_project": {
          const wanted = input.alias ? aliasFor(input.alias, config) : input.path;
          if (!wanted) {
            throw new Error(
              "open_project needs path, or alias from the plugin's projects option." +
                (config.projects ? ` Known aliases: ${Object.keys(config.projects).join(", ")}.` : ""),
            );
          }
          const project = readable(wanted);
          // A saved project records its core and settings but not where its
          // firmware files live; match them as open_game does, from the
          // core the project names. Unreadable project files keep the
          // engine's own answer.
          let firmwareMap: Record<string, string> = input.firmware ? resolved(input.firmware, readable) : {};
          const fwNotes: string[] = [];
          const recorded = readProjectRecord(project);
          if (recorded?.coreName) {
            try {
              const described = await describedCore(client, recorded.coreName);
              const filled = firmwareMapFor(described, state.paths.firmware, recorded.settings ?? {}, firmwareMap);
              firmwareMap = filled.map;
              fwNotes.push(...filled.notes);
            } catch {
              // The server cannot describe that core; the engine answers for the project itself.
            }
          }
          const opened = await client.callJson<Record<string, unknown>>("open_project", {
            path: project,
            ...(Object.keys(firmwareMap).length > 0 ? { firmware: firmwareMap } : {}),
            ...(input.discard_unsaved ? { discard_unsaved: true } : {}),
          });
          await sessions.refresh(sessionID);
          return {
            output: opened,
            content: answer(`${describeMachine(opened, project)}${fwNotes.length ? `; ${fwNotes.join("; ")}` : ""}`),
          };
        }

        case "open_game": {
          if (!input.core) throw new Error("open_game needs a core, from list_cores.");
          const games = toList(input.game).map((file) => readable(file));
          const bySlot: Record<string, string[]> = input.files ? resolvedList(input.files, readable) : {};
          const described = await describedCore(client, input.core);
          const slots = slotsFrom(described);
          const notes: string[] = [];
          // A zip no slot takes is refused by the engine by name, and games
          // folders are mostly archives: unpack the entries a slot can take
          // into the work folder and open those instead, saying so.
          const expandZip = (file: string, zipAccepted: boolean, fits: (extension: string) => boolean): string[] => {
            if (path.extname(file).slice(1).toLowerCase() !== "zip" || zipAccepted) return [file];
            const data = readFileSync(file);
            const entries = listZipEntries(data, path.basename(file));
            const wanted = entries.filter(
              (entry) => !entry.name.endsWith("/") && fits(path.extname(entry.name).slice(1).toLowerCase()),
            );
            if (wanted.length === 0) {
              const held = entries.filter((entry) => !entry.name.endsWith("/")).map((entry) => entry.name);
              throw new Error(
                `${path.basename(file)} is a zip holding ${held.length ? held.join(", ") : "nothing"}, and no entry is a kind of file a slot takes ` +
                  `(${slots.map((slot) => `${String(slot.id)} (${formatsOf(slot).join(", ")})`).join("; ")}). ` +
                  "Extract one by hand and open that file.",
              );
            }
            const dir = path.join(state.paths.work, "unzipped", sanitize(path.basename(file, path.extname(file))));
            mkdirSync(dir, { recursive: true });
            return wanted.map((entry) => {
              const dest = path.join(dir, sanitize(path.basename(entry.name)));
              writeFileSync(dest, unzipEntry(data, entry, path.basename(file)));
              notes.push(`extracted ${entry.name} from ${path.basename(file)} to ${dest}`);
              return dest;
            });
          };
          const anySlotTakes = (extension: string): boolean =>
            slots.length === 0 || slots.some((slot) => formatsOf(slot).includes(extension));
          const expandedGames = games.flatMap((file) =>
            expandZip(file, slots.some((slot) => formatsOf(slot).includes("zip")), anySlotTakes),
          );
          for (const [slot, list] of Object.entries(bySlot)) {
            const declared = slots.find((entry) => String(entry.id) === slot);
            if (!declared) continue; // the engine names the unknown slot itself
            bySlot[slot] = list.flatMap((file) =>
              expandZip(
                file,
                formatsOf(declared).includes("zip"),
                (extension) => formatsOf(declared).includes(extension),
              ),
            );
          }
          if (expandedGames.length > 0) {
            const placed = placeGames(input.core, expandedGames, slots);
            for (const [slot, list] of Object.entries(placed)) bySlot[slot] = [...(bySlot[slot] ?? []), ...list];
          }
          // A core whose slots are all optional (sonic3air) opens with none;
          // say so only when the call named no files at all, so a plain
          // mistake still gets a sentence rather than the engine's.
          if (Object.keys(bySlot).length === 0 && input.files === undefined && games.length === 0) {
            throw new Error(
              'open_game needs the game: "game" with its file, or "files" as slot to files, the slots describe_core names.',
            );
          }
          // Firmware the caller did not map is matched in the build's own
          // Firmware folder by SHA1, then name, then stem — only for ids
          // the effective settings require.
          const filled = firmwareMapFor(described, state.paths.firmware, input.settings ?? {}, input.firmware ? resolved(input.firmware, readable) : {});
          notes.push(...filled.notes);
          const firmwareMap = filled.map;
          const opened = await client.callJson<Record<string, unknown>>("open_game", {
            core: input.core,
            ...(input.system ? { system: input.system } : {}),
            files: bySlot,
            ...(input.settings ? { settings: input.settings } : {}),
            ...(Object.keys(firmwareMap).length > 0 ? { firmware: firmwareMap } : {}),
            ...(input.discard_unsaved ? { discard_unsaved: true } : {}),
          });
          await sessions.refresh(sessionID);
          return {
            output: opened,
            content: answer(
              `${describeMachine(opened, games[0] ?? input.core)}${notes.length ? `; ${notes.join("; ")}` : ""}`,
            ),
          };
        }

        case "create": {
          // Measured: create_project is the window's New Project window. A
          // windowless server lists no such tool, and the model that tried it
          // got "there is no tool called 'create_project'" after paying a call.
          if (!hasTool(client, "create_project")) {
            throw new Error(
              "A windowless machine makes a project with open_game: give the core and the game's file. " +
                'create_project is the window\'s New Project window; say so and switch with chimera_mode { "mode": "window" } if it is wanted.',
            );
          }
          const created = await client.callJson<Record<string, unknown>>("create_project", {
            ...(input.core ? { core: input.core } : {}),
            ...(input.system ? { system: input.system } : {}),
            ...(input.game ? { game: guardedList(input.game, readable) } : {}),
            ...(input.files ? { files: resolvedList(input.files, readable) } : {}),
            ...(input.settings ? { settings: input.settings } : {}),
            ...(input.firmware ? { firmware: resolved(input.firmware, readable) } : {}),
            ...(input.discard_unsaved ? { discard_unsaved: true } : {}),
          });
          await sessions.refresh(sessionID);
          return { output: created, content: answer(describeMachine(created, input.core ?? "a new project")) };
        }

        case "save": {
          const wanted = input.path ? writablePath(input.path) : undefined;
          const saved = await client.callJson("save_project", {
            ...(wanted ? { path: wanted } : {}),
            ...(input.overwrite ? { overwrite: true } : {}),
          });
          await sessions.refresh(sessionID);
          return {
            output: saved,
            content: answer(`saved${wanted ? ` to ${wanted}` : " where the project was"}`),
          };
        }

        case "export": {
          if (!input.path) throw new Error("export needs the movie file's path.");
          const wanted = writablePath(input.path);
          const exported = await client.callJson("export_movie", {
            path: wanted,
            ...(input.overwrite ? { overwrite: true } : {}),
          });
          return { output: exported, content: answer(`exported to ${wanted}`) };
        }

        case "close": {
          // Measured: a window has close_tastudio and no close; the windowless
          // machine has close and no TAStudio. The server's own list decides.
          const closer = hasTool(client, "close_tastudio") ? "close_tastudio" : "close";
          const closed = await client.callJson(closer, {
            ...(input.discard_unsaved ? { discard_unsaved: true } : {}),
          });
          state.facts = undefined;
          state.idleText = "No project is open in Chimera";
          return { output: closed, content: answer("closed the project") };
        }

        default:
          throw new Error(`chimera_project does not know the action "${String(input.action)}".`);
      }
    },
  };
}

function toList(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function guardedList(value: string | string[], allow: Allow): string | string[] {
  const list = toList(value).map((file) => allow(file));
  return list.length === 1 ? list[0]! : list;
}

function resolved(files: Record<string, string>, allow: Allow): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([key, file]) => [key, allow(file)]));
}

function resolvedList(files: Record<string, string[]>, allow: Allow): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(files).map(([slot, list]) => [slot, list.map((file) => allow(file))]),
  );
}

/** A slot a core declares, as describe_core lists it under `file_slots`. */
interface FileSlot {
  id?: unknown;
  formats?: unknown;
  max?: unknown;
}

/** Everything a core declares: slots, settings and firmware ids. */
async function describedCore(client: ChimeraClient, core: string): Promise<Record<string, unknown>> {
  return await client.callJson<Record<string, unknown>>("describe_core", { core });
}

/**
 * The slots a core declares. Measured against 1.0.0 and 1.7.0: open_game takes
 * only a slot map, so a plain `game` file has to be placed in one here. A core
 * that declares none fills the slot the engine calls "rom".
 */
function slotsFrom(described: Record<string, unknown>): FileSlot[] {
  const slots = Array.isArray(described.file_slots) ? (described.file_slots as FileSlot[]) : [];
  return slots.filter((slot) => typeof slot?.id === "string");
}

/**
 * The firmware map for one open: entries mapped by hand win, the rest are
 * matched in the build's Firmware folder — by SHA1, then name, then stem —
 * for the ids the effective settings require. Settings are the core's
 * declared defaults under the caller's (or the saved project's) own.
 */
function firmwareMapFor(
  described: Record<string, unknown>,
  folder: string | undefined,
  settings: Record<string, unknown>,
  manual: Record<string, string>,
): { map: Record<string, string>; notes: string[] } {
  const map: Record<string, string> = { ...manual };
  const notes: string[] = [];
  const declared = Array.isArray(described.firmware) ? (described.firmware as FirmwareDecl[]) : [];
  if (declared.length === 0 || !folder) return { map, notes };
  const effective: Record<string, unknown> = { ...settings };
  for (const setting of Array.isArray(described.settings) ? described.settings : []) {
    if (setting && typeof setting === "object" && typeof (setting as { name?: unknown }).name === "string") {
      const decl = setting as { name: string; default?: unknown };
      if (!(decl.name in effective) && "default" in decl) effective[decl.name] = decl.default;
    }
  }
  for (const [id, match] of matchFirmware(declared, folder, effective)) {
    if (!(id in map)) {
      map[id] = match.path;
      notes.push(`firmware ${id} auto-matched to ${match.path} (${match.via})`);
    }
  }
  return { map, notes };
}

/** What a saved project file says about itself: its core's name and its recorded settings. */
function readProjectRecord(project: string): { coreName?: string; settings?: Record<string, unknown> } | null {
  try {
    const parsed = JSON.parse(readFileSync(project, "utf8")) as {
      core?: { name?: unknown; file?: unknown };
      settings?: Record<string, unknown>;
    };
    const coreName =
      typeof parsed.core?.name === "string" ? parsed.core.name : typeof parsed.core?.file === "string" ? parsed.core.file : undefined;
    const settings =
      parsed.settings && typeof parsed.settings === "object" && !Array.isArray(parsed.settings) ? parsed.settings : undefined;
    return { coreName, settings };
  } catch {
    return null;
  }
}

/** A name a work folder can hold: entry and folder names from an archive are not trusted as paths. */
function sanitize(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  return cleaned === "" ? "entry" : cleaned;
}

function formatsOf(slot: FileSlot): string[] {
  return Array.isArray(slot.formats) ? slot.formats.map((format) => String(format).toLowerCase()) : [];
}

/** Each file in the first declared slot that takes its extension and has room. */
function placeGames(
  core: string,
  games: readonly string[],
  slots: readonly FileSlot[],
): Record<string, string[]> {
  const placed: Record<string, string[]> = {};
  if (slots.length === 0) {
    for (const file of games) (placed.rom ??= []).push(file);
    return placed;
  }
  for (const file of games) {
    const extension = path.extname(file).slice(1).toLowerCase();
    const slot = slots.find((entry) => {
      const id = String(entry.id);
      // Measured on AppleWin: a slot that takes many files says `max: -1`.
      const room = typeof entry.max === "number" && entry.max >= 0 ? entry.max : Number.POSITIVE_INFINITY;
      return (placed[id] ?? []).length < room && formatsOf(entry).includes(extension);
    });
    if (!slot) {
      const described = slots
        .map((entry) => {
          const formats = formatsOf(entry);
          return formats.length > 0 ? `${String(entry.id)} (${formats.join(", ")})` : String(entry.id);
        })
        .join("; ");
      throw new Error(
        `${path.basename(file)} is not a kind of file ${core} takes, or its slot is already filled. ` +
          `The slots are: ${described}. chimera_project { "action": "describe_core", "core": "${core}" } says what each takes.`,
      );
    }
    (placed[String(slot.id)] ??= []).push(file);
  }
  return placed;
}

function aliasFor(alias: string, config: PluginConfig): string | undefined {
  const found = config.projects?.[alias];
  if (!found) {
    throw new Error(
      `The plugin has no project called "${alias}".` +
        (config.projects ? ` Known: ${Object.keys(config.projects).join(", ")}.` : " The projects option is empty."),
    );
  }
  return found;
}

function describeMachine(opened: Record<string, unknown>, openedFrom: string): string {
  const project = opened.project ?? path.basename(openedFrom);
  const core = opened.core ? ` (${String(opened.core)})` : "";
  const length = opened.movie_length ?? opened.movieLength;
  return `opened ${String(project)}${core}${length !== undefined ? `, ${String(length)} frames` : ""}`;
}

function renderCores(cores: Record<string, unknown>): string {
  const list = Array.isArray(cores.cores) ? cores.cores : [];
  if (list.length === 0) return JSON.stringify(cores).slice(0, 2000);
  return list
    .map((entry) => {
      const core = entry as Record<string, unknown>;
      const name = core.name ?? core.file ?? "?";
      const systems = Array.isArray(core.systems) ? `: ${core.systems.join(", ")}` : "";
      const extensions = Array.isArray(core.extensions) ? ` (${core.extensions.join(" ")})` : "";
      return `  ${String(name)}${systems}${extensions}`;
    })
    .join("\n");
}
