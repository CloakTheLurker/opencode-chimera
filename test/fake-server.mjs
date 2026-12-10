// A stand-in for chimera-mcp, so the plugin's tests need no Chimera and no game.
//
// It speaks the same newline-delimited JSON-RPC: initialize, tools/list and
// tools/call. Its answers copy the shapes measured from the real builds on
// 2026-12-06. FAKE_MODE=window answers status with the sentence a stopped
// window's server gives, which is how the plugin tells "no window" from "no
// machine". FAKE_FLAVOR=base answers with base Chimera's tool list and
// parameters (status.controls, get_input.with_polled, try_input, search_steps).

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const MODE = process.env.FAKE_MODE ?? "headless";
const FLAVOR = process.env.FAKE_FLAVOR ?? "csx";
const BASE = FLAVOR === "base";
// Lua lives in the window's Lua Console; the windowless server lists none of it.
const WINDOW = MODE === "window" || MODE === "window-busy";
// The window's server takes one agent; a second is told so, as the real one is.
const BUSY = MODE === "window-busy";
const NO_WINDOW = "Chimera's MCP server is not started: Tools > MCP Server... > Start";
const KEY = "#P1 Up|P1 Down|P1 Left|P1 Right|P1 A|P1 B|P1 Select|P1 Start|";
// A real 1x1 transparent PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const state = {
  machineOpen: false,
  project: "gridWalker.win",
  frame: 0,
  movieLength: 70,
  entries: Array.from({ length: 70 }, (_, frame) => (frame > 0 && frame < 20 ? "|.D......|" : "|........|")),
  branches: [],
  watches: [],
  candidates: 0,
  dirty: false,
  searchUndo: 0,
  consoleLines: ["emu.framecount() -> 0", "hello from a script"],
  openedWith: null,
  luaScripts: [],
};

const properties = (extra = {}, required = []) => ({
  type: "object",
  properties: { ...extra },
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

function tool(name, description, extra = {}, required = [], baseOnly = false) {
  return { name, description, inputSchema: properties(extra, required), baseOnly };
}

const tools = [
  tool("status", "Where Chimera is.", BASE ? { controls: { type: "boolean" } } : {}),
  tool("get_input", "The movie's input.", {
    from: { type: "integer" },
    count: { type: "integer" },
    with_polled: { type: "boolean" },
  }),
  tool("screenshot", "The picture.", {
    max_width: { type: "integer" },
    layers: { type: "string", enum: ["game", "with_lua"] },
  }),
  tool("seek", "Moves the machine.", { frame: { type: "integer" }, extend: { type: "boolean" } }, ["frame"]),
  tool(
    "advance_until",
    "Plays until a value meets a condition.",
    {
      domain: { type: "string" },
      address: { type: "integer" },
      property: { type: "string" },
      op: { type: "string" },
      value: { type: "number" },
      max_frames: { type: "integer" },
    },
    ["op"],
  ),
  tool("watch", "Names values to be told.", { watches: { type: "array" } }, ["watches"]),
  tool("set_buttons", "Presses buttons over a range.", {
    frame: { type: "integer" },
    count: { type: "integer" },
    buttons: { type: "object" },
    axes: { type: "object" },
  }, ["frame"]),
  tool("press_buttons", "Presses buttons on a schedule.", { presses: { type: "array" } }, ["presses"]),
  tool("set_input", "Replaces input lines.", {
    frame: { type: "integer" },
    entries: { type: "array" },
  }, ["frame", "entries"]),
  tool("insert_frames", "Inserts frames.", { frame: { type: "integer" }, count: { type: "integer" } }, ["frame"]),
  tool("delete_frames", "Deletes frames.", { frame: { type: "integer" }, count: { type: "integer" } }, ["frame"]),
  tool("undo", "Undoes the last step."),
  tool("list_branches", "The branches."),
  tool("save_branch", "Saves a branch.", { note: { type: "string" } }),
  tool("load_branch", "Loads a branch.", { number: { type: "integer" } }, ["number"]),
  tool("list_cores", "The cores."),
  tool("describe_core", "What one core declares.", { core: { type: "string" } }, ["core"]),
  tool("open_project", "Opens a project.", { path: { type: "string" } }, ["path"]),
  tool(
    "open_game",
    "Opens a game.",
    {
      core: { type: "string" },
      files: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
      settings: { type: "object" },
      firmware: { type: "object" },
    },
    ["core", "files"],
  ),
  tool("save_project", "Saves the project.", { path: { type: "string" }, overwrite: { type: "boolean" } }),
  tool("export_movie", "Exports the movie.", { path: { type: "string" } }, ["path"]),
  tool("close", "Closes the project.", { discard_unsaved: { type: "boolean" } }),
  tool("capture_series", "Pictures on a schedule.", {
    every: { type: "number" },
    count: { type: "integer" },
    first: { type: "number" },
    unit: { type: "string" },
    folder: { type: "string" },
    images: { type: "boolean" },
  }, ["every", "count"]),
  tool("search_start", "Starts a search.", { domain: { type: "string" }, size: { type: "integer" } }, ["domain"]),
  tool("search_filter", "Filters the search.", { op: { type: "string" }, value: { type: "number" }, previous: { type: "boolean" } }, ["op"]),
  tool("search_results", "What is left.", { limit: { type: "integer" } }),
  tool("search_undo", "Takes a filter back."),
  tool("read_memory", "Reads memory.", { domain: { type: "string" }, address: { type: "integer" } }, ["domain", "address"]),
  tool("list_memory", "The memory domains."),
  tool("list_markers", "The markers."),
  tool("write_memory", "Writes memory.", { domain: { type: "string" }, address: { type: "integer" }, value: { type: "number" } }),
  tool("slow", "Answers late, for the timeout test."),
  ...(BASE
    ? [
        tool("try_input", "Tries input without changing the movie.", {
          frames: { type: "integer" },
          entries: { type: "array" },
          buttons: { type: "array" },
          read: { type: "array" },
          each_frame: { type: "boolean" },
          picture: { type: "boolean" },
        }, ["frames"], true),
        tool("search_steps", "Several search rounds in one call.", { steps: { type: "array" } }, ["steps"], true),
        tool("snapshot", "Keeps the machine."),
        tool("restore", "Puts the machine back.", { id: { type: "integer" } }),
      ]
    : []),
  ...(WINDOW
    ? [
        tool("create_project", "Makes a project.", { core: { type: "string" } }),
        tool("lua_functions", "Chimera's Lua functions.", {
          library: { type: "string" },
          search: { type: "string" },
          limit: { type: "integer" },
        }),
        tool("run_lua", "Runs a line of Lua in the console.", {
          code: { type: "string" },
          seconds: { type: "number" },
          frames: { type: "integer" },
        }, ["code"]),
        tool("lua_script", "Starts or stops a script file.", { path: { type: "string" }, stop: { type: "boolean" } }, ["path"]),
        tool("lua_console", "What the console printed.", { since: { type: "integer" }, limit: { type: "integer" } }),
        tool("lua_scripts", "The console's script list."),
        tool("close_tastudio", "Closes the project, as closing TAStudio does.", {
          discard_unsaved: { type: "boolean" },
        }),
      ]
    : []),
];

const offered = tools.filter((entry) => !entry.baseOnly || BASE).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

/**
 * What a core declares it takes. AppleWin is here because its disk slot says
 * `max: -1` (as many disks as you like), which a plugin must not read as none.
 */
function slotsOf(core) {
  if (core === "AppleWin") {
    return [
      { id: "floppy1", title: "Disk 1", min: 1, max: -1, formats: ["dsk", "po", "woz"] },
      { id: "harddisk", title: "Hard disk", min: 0, max: 2, formats: ["hdv"] },
    ];
  }
  if (core === "mGBA") {
    return [
      { id: "game", title: "Game", min: 1, max: 1, formats: ["gba", "gb", "gbc", "sgb"] },
      { id: "savedata", title: "Save", min: 0, max: 1, formats: ["sav"] },
    ];
  }
  if (core === "sonic3air") {
    // Every slot optional: the core opens with no files and says what it needs.
    return [
      { id: "mods", title: "Mods", min: 0, max: -1, formats: ["zip"] },
      { id: "savedata", title: "Save", min: 0, max: 1, formats: ["zip"] },
    ];
  }
  return [{ id: "rom", title: "Game", min: 1, max: 1, formats: ["bin", "testrom"] }];
}

function text(value) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], isError: false };
}
function failure(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}

function watchesNow() {
  return {
    watches: state.watches.map((watch) =>
      watch.property ? { name: watch.name ?? watch.property, value: state.frame } : { name: watch.name ?? "watch", value: state.frame % 256 },
    ),
  };
}

function statusFacts() {
  if (BUSY) {
    return { machine_open: false, changes_allowed: false, idle: "another agent is already connected to Chimera's MCP server" };
  }
  if (MODE === "window" && !state.machineOpen) {
    return { machine_open: false, changes_allowed: false, idle: NO_WINDOW };
  }
  if (!state.machineOpen) return { machine_open: false, changes_allowed: true };
  return {
    project: state.project,
    project_file: `C:/games/${state.project}.chimeraProject`,
    unsaved_changes: state.dirty,
    paused: true,
    machine_open: true,
    changes_allowed: true,
    core: "Synth",
    system: "Synthetic Witness",
    frame: state.frame,
    movie_length: state.movieLength,
    picture: { width: 128, height: 120 },
    buttons: ["P1 Up", "P1 Down", "P1 Left", "P1 Right", "P1 A", "P1 B", "P1 Select", "P1 Start"],
    axes: [],
    ...watchesNow(),
  };
}

function inputAt(from, count) {
  // The engine answers only the lines the movie has; asking past its end is a
  // smaller count, not an error. A fake that echoed the request hid that.
  const have = Math.min(count, Math.max(state.movieLength - from, 0));
  const entries = [];
  const polled = [];
  for (let index = 0; index < have; index += 1) {
    const frame = from + index;
    entries.push(state.entries[frame] ?? "|........|");
    polled.push(frame <= state.frame ? true : null);
  }
  return { movie_length: state.movieLength, from, key: KEY, count: entries.length, entries, ...(BASE ? {} : {}), polled };
}

function call(name, args = {}) {
  if (process.env.FAKE_TRACE) console.error("[call]", name, JSON.stringify(args).slice(0, 160));
  switch (name) {
    case "status":
      return text(statusFacts());
    case "list_memory":
      return text({ domains: [{ name: "RAM", size: 4096, writable: true }], buses: [{ name: "Bus", size: 196608, writable: false }] });
    case "list_branches":
      return text({ branches: state.branches.map((branch, index) => ({ ...branch, number: index + 1, current: branch.frame === state.frame })) });
    case "list_cores":
      return text({ cores: [{ file: "synth-box.chimeraCore", name: "Synth", systems: ["Synthetic Witness"], extensions: ["bin", "testrom"] }] });
    case "describe_core":
      return text({
        file: "synth-box.chimeraCore",
        name: args.core,
        version: "fake",
        settings:
          args.core === "mGBA"
            ? [
                { name: "model", type: "enum", options: ["GBA", "GB"], default: "GBA" },
                { name: "bios", type: "enum", options: ["on", "off"], default: "on" },
              ]
            : [],
        ...(args.core === "mGBA"
          ? {
              firmware: [
                {
                  id: "gba_bios.bin",
                  size: 4,
                  sha1: createHash("sha1").update("BIOS").digest("hex"),
                  requiredWhen: { all: [{ setting: "bios", is: "on" }, { setting: "model", is: "GBA" }] },
                },
              ],
            }
          : {}),
        file_slots: slotsOf(args.core),
      });
    case "list_markers":
      return text({ markers: [] });
    case "get_input":
      if (!state.machineOpen) return failure("No movie is open in Chimera.");
      return text(inputAt(Number.isInteger(args.from) ? args.from : 0, Number.isInteger(args.count) ? args.count : 100));
    case "open_project": {
      const path = typeof args.path === "string" ? args.path : "";
      if (path.includes("missing")) return failure(`The project could not be opened: cannot read ${path}`);
      if (path.includes("needsbios") && !args.firmware?.["gba_bios.bin"]) {
        return failure("mGBA: error.bios gba_bios.bin 16384");
      }
      state.machineOpen = true;
      state.frame = 0;
      state.dirty = false;
      return text({ project: state.project, core: "Synth", movie_length: state.movieLength });
    }
    case "open_game": {
      // Measured: no "game" argument exists. The engine reads only the slot
      // map, and a file of a kind no slot takes is refused with its formats.
      const slots = slotsOf(args.core);
      const files = args.files && typeof args.files === "object" ? args.files : {};
      const given = Object.entries(files).flatMap(([slot, list]) =>
        Array.isArray(list) ? list.map((file) => ({ slot, file })) : [],
      );
      for (const { slot, file } of given) {
        const declared = slots.find((entry) => entry.id === slot);
        if (!declared) return failure(`there is no file slot called '${slot}'.`);
        const extension = String(file).split(".").pop().toLowerCase();
        if (!declared.formats.includes(extension)) {
          return failure(`file '${String(file).split(/[\\/]/).pop()}' is not a format slot '${slot}' accepts`);
        }
      }
      // mGBA with the BIOS on needs its firmware mapped, as the real core does.
      if (
        args.core === "mGBA" &&
        args.settings?.bios !== "off" &&
        (args.settings?.model ?? "GBA") === "GBA" &&
        !args.firmware?.["gba_bios.bin"]
      ) {
        return failure("error.rom_missing: gba_bios.bin is required when bios is on");
      }
      const required = slots.filter((entry) => (typeof entry.min === "number" ? entry.min : 1) >= 1);
      if (given.length === 0 && required.length > 0) {
        return failure(`slot '${required[0].id}' needs at least 1 file(s), 0 given`);
      }
      state.openedWith = args;
      state.machineOpen = true;
      state.frame = 0;
      state.entries = [];
      state.movieLength = 0;
      state.dirty = false;
      state.project = "fake-game";
      return text({ project: "fake-game", core: args.core ?? "Synth", movie_length: state.movieLength });
    }
    case "create_project":
      if (!WINDOW) return failure('Chimera has no tool called "create_project".');
      state.machineOpen = true;
      return text({ project: "new-project", core: args.core ?? "Synth", movie_length: state.movieLength });
    case "save_project":
      return text({ path: args.path ?? "C:/work/project.chimeraProject" });
    case "export_movie":
      return text({ path: args.path });
    case "close":
      state.machineOpen = false;
      return text({ closed: true });
    case "close_tastudio":
      if (!WINDOW) return failure('Chimera has no tool called "close_tastudio".');
      state.machineOpen = false;
      state.dirty = false;
      return text({ closed: true, discarded: args.discard_unsaved === true });
    case "screenshot": {
      if (!state.machineOpen) return failure("No project is open in Chimera, so there is no machine to ask.");
      if (args.layers === "with_lua" && !WINDOW) {
        return failure("The picture as the window shows it needs the window: without one there is no Lua drawing.");
      }
      return {
        content: [
          { type: "image", data: PNG, mimeType: "image/png" },
          {
            type: "text",
            text: JSON.stringify({
              frame: state.frame,
              width: 128,
              height: 120,
              picture_width: 128,
              picture_height: 120,
              blank: true,
              dominant_colour: "#000000",
              coverage: 1,
            }),
          },
        ],
        isError: false,
      };
    }
    case "seek": {
      if (!state.machineOpen) return failure("No movie is open in Chimera.");
      const wanted = Math.max(Number(args.frame ?? 0), 0);
      // Measured: a frame past the end is refused unless extend says to add it,
      // and extend itself refuses on a movie of no frames (insert_frames adds).
      if (wanted > state.movieLength - 1) {
        if (args.extend !== true || state.movieLength === 0) {
          return failure(`'frame' must be between 0 and the movie's length, ${wanted}.`);
        }
        while (state.entries.length < wanted + 1) state.entries.push("|........|");
        state.movieLength = state.entries.length;
      }
      state.frame = Math.min(wanted, state.movieLength - 1);
      return text({ frame: state.frame, ...watchesNow() });
    }
    case "advance_until": {
      if (!state.machineOpen) return failure("No movie is open in Chimera.");
      inMemory(args);
      const max = Number.isInteger(args.max_frames) ? args.max_frames : 600;
      const start = state.frame;
      state.frame = Math.min(state.frame + Math.min(max, 1), state.movieLength - 1);
      return text({ frame: state.frame, from: start, ...watchesNow() });
    }
    case "watch":
      state.watches = Array.isArray(args.watches) ? args.watches : [];
      return text(watchesNow());
    case "set_buttons": {
      if (!state.machineOpen) return failure("No movie is open in Chimera.");
      const frame = Math.max(0, Number(args.frame ?? 0));
      const count = Math.max(1, Number(args.count ?? 1));
      const names = Object.entries(args.buttons ?? {});
      // Past the end, the engine adds frames, as a hand edit does.
      while (state.entries.length < frame + count) state.entries.push("|........|");
      state.movieLength = state.entries.length;
      for (let at = frame; at < Math.min(frame + count, state.movieLength); at += 1) {
        state.dirty = true;
        state.entries[at] = names.length ? `|.${names[0][1] ? "A" : "."}......|` : "|........|";
      }
      return text({ frame, count, movie_length: state.movieLength });
    }
    case "press_buttons": {
      if (!state.machineOpen) return failure("No movie is open in Chimera.");
      const presses = Array.isArray(args.presses) ? args.presses : [];
      for (const press of presses) {
        const start = Number.isInteger(press.frame) ? press.frame : state.frame + Number(press.after ?? 0);
        const hold = Number(press.hold ?? 6);
        if (start + hold > state.movieLength) {
          return failure(`'frame' must be between 0 and the movie's length, ${start + hold}.`);
        }
        for (let at = start; at < Math.min(start + hold, state.movieLength); at += 1) {
          state.dirty = true;
          state.entries[at] = "|.A......|";
        }
        state.frame = Math.min(start, state.movieLength - 1);
      }
      return text({ frame: state.frame, count: presses.length, movie_length: state.movieLength });
    }
    case "set_input": {
      if (!state.machineOpen) return failure("No movie is open in Chimera.");
      const frame = Math.max(0, Number(args.frame ?? 0));
      const entries = Array.isArray(args.entries) ? args.entries : [];
      entries.forEach((entry, index) => {
        if (frame + index < state.movieLength) state.entries[frame + index] = entry;
      state.dirty = true;
      });
      return text({ entries, polled: entries.map(() => null) });
    }
    case "insert_frames": {
      const frame = Math.max(0, Number(args.frame ?? 0));
      const count = Math.max(1, Number(args.count ?? 1));
      state.dirty = true;
      state.entries.splice(frame, 0, ...Array.from({ length: count }, () => "|........|"));
      state.movieLength = state.entries.length;
      return text({ frame, count, movie_length: state.movieLength });
    }
    case "delete_frames": {
      const frame = Math.max(0, Number(args.frame ?? 0));
      const count = Math.max(1, Number(args.count ?? 1));
      state.dirty = true;
      state.entries.splice(frame, count);
      state.movieLength = state.entries.length;
      state.frame = Math.min(state.frame, state.movieLength - 1);
      return text({ frame, count, movie_length: state.movieLength });
    }
    case "undo":
      return text({ undone: true });
    case "save_branch":
      state.branches.push({ frame: state.frame, note: args.note, taken: "2026-12-06 00:00:00" });
      return text({ number: state.branches.length });
    case "load_branch": {
      const branch = state.branches[Number(args.number ?? 1) - 1];
      if (!branch) return failure(`There is no branch ${String(args.number)}.`);
      state.frame = branch.frame;
      return text({ frame: state.frame, ...watchesNow() });
    }
    case "capture_series": {
      // Measured on 1.7.1: the windowless engine writes only inside its work
      // folder and refuses any other capture folder by name.
      const folder = String(args.folder ?? "");
      if (!folder.split(/[\\/]/).includes("work")) {
        return failure(`'${folder}' is not in the work folder. This server writes only inside the folder given with --work when it was started.`);
      }
      if (!existsSync(folder)) {
        return failure(`The folder '${folder}' does not exist.`);
      }
      const count = Math.max(1, Number(args.count ?? 1));
      const frames = Array.from({ length: count }, (_, index) => state.frame + index);
      try {
        mkdirSync(folder, { recursive: true });
        for (const frame of frames) writeFileSync(`${folder}/shot-${frame}.png`, Buffer.from(PNG, "base64"));
      } catch {
        // The shape of the answer is what the plugin tests read.
      }
      return text({ folder: args.folder, frames, pictures: frames.map((frame) => ({ frame, blank: true, file: `${args.folder}/shot-${frame}.png` })) });
    }
    case "search_start":
      state.candidates = 4096;
      return text({ candidates: state.candidates });
    case "search_filter":
      state.searchUndo = state.candidates;
      state.candidates = Math.max(1, Math.floor(state.candidates / 2));
      return text({ candidates: state.candidates });
    case "search_results":
      return text({
        candidates: state.candidates,
        values: Array.from({ length: Math.min(Number(args.limit ?? 20), state.candidates) }, (_, index) => ({
          address: 0xc000 + index,
          value: state.frame % 256,
          previous: (state.frame + 1) % 256,
        })),
      });
    case "search_undo":
      state.candidates = state.searchUndo;
      return text({ candidates: state.candidates });
    case "try_input": {
      if (!BASE) return failure(`Chimera has no tool called "try_input".`);
      const reads = Array.isArray(args.read) ? args.read : [];
      return text({
        frame: state.frame,
        read: reads.map((read) => ({ name: read.name ?? read.property ?? "value", value: state.frame + Number(args.frames ?? 0) })),
      });
    }
    case "search_steps": {
      if (!BASE) return failure(`Chimera has no tool called "search_steps".`);
      const steps = Array.isArray(args.steps) ? args.steps : [];
      let left = 4096;
      const answered = steps.map((step) => {
        left = Math.max(1, Math.floor(left / 2));
        return { frame: step.frame, candidates: left };
      });
      return text({ steps: answered });
    }
    case "lua_functions": {
      if (!WINDOW) return failure('Chimera has no tool called "lua_functions".');
      const all = [
        { name: "emu.framecount", library: "emu", text: "The frame the machine is on." },
        { name: "memory.read_u8", library: "memory", text: "One byte at an address." },
        { name: "joypad.get", library: "joypad", text: "The buttons held this frame." },
        { name: "movie.length", library: "movie", text: "The movie's length in frames." },
      ];
      const search = typeof args.search === "string" ? args.search.toLowerCase() : undefined;
      const library = typeof args.library === "string" ? args.library : undefined;
      const found = all.filter(
        (entry) =>
          (!library || entry.library === library) &&
          (!search || entry.name.toLowerCase().includes(search) || entry.text.toLowerCase().includes(search)),
      );
      return text({ functions: found.slice(0, Number(args.limit ?? 200)) });
    }
    case "run_lua": {
      if (!WINDOW) return failure('Chimera has no tool called "run_lua".');
      const code = typeof args.code === "string" ? args.code : "";
      if (code.includes("nil.value")) return failure("lua:1: attempt to index a nil value (field 'value')");
      state.consoleLines.push("[agent] " + code);
      const results = code.replace(/\s+/g, " ") === "return 1 + 1" ? [2] : [];
      return text({ results, output: "[agent] " + code + "\n" });
    }
    case "lua_script": {
      if (!WINDOW) return failure('Chimera has no tool called "lua_script".');
      const file = String(args.path ?? "");
      if (file.includes("bad")) return failure(file + ":3: attempt to index a nil value");
      if (args.stop) {
        state.luaScripts = state.luaScripts.filter((entry) => entry.path !== file);
        return text({ running: false, path: file, printed: ["stopped"] });
      }
      state.luaScripts.push({ path: file, running: true });
      return text({ running: true, path: file, printed: ["started"] });
    }
    case "lua_console": {
      if (!WINDOW) return failure('Chimera has no tool called "lua_console".');
      const limit = Number(args.limit ?? 200);
      const since = Number.isInteger(args.since) ? Math.max(0, args.since) : 0;
      const lines = state.consoleLines.slice(since, since + limit);
      return text({ first: since, lines, next: since + lines.length, total: state.consoleLines.length });
    }
    case "lua_scripts": {
      if (!WINDOW) return failure('Chimera has no tool called "lua_scripts".');
      return text({ scripts: state.luaScripts });
    }
    case "read_memory":
      return text({ values: [state.frame % 256] });
    case "write_memory":
      return text({ written: 1 });
    default:
      return failure(`Chimera has no tool called "${name}".`);
  }
}

/** A domain check, so a bad domain fails the way the engine fails. */
function inMemory(args) {
  const domain = args.domain;
  if (typeof domain === "string" && domain !== "RAM" && domain !== "Bus") {
    throw new Error(`The value cannot be read: there is no domain or bus called '${domain}'.`);
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stderr.write(`fake: ignored ${line.slice(0, 80)}\n`);
    return;
  }
  if (typeof message.method !== "string") return;
  const id = message.id;
  if (message.method === "initialize") {
    reply(id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "chimera", title: "Chimera", version: `fake-${FLAVOR}` },
      instructions: "Fake Chimera. Call list_cores, then open_project.",
    });
    return;
  }
  if (message.method === "tools/list") {
    reply(id, { tools: offered });
    return;
  }
  if (message.method === "tools/call") {
    const params = message.params ?? {};
    if (params.name === "slow") {
      setTimeout(() => reply(id, text({ late: true })), 400);
      return;
    }
    try {
      reply(id, call(params.name, params.arguments ?? {}));
    } catch (error) {
      reply(id, failure(error instanceof Error ? error.message : String(error)));
    }
    return;
  }
  reply(id, undefined, { code: -32601, message: `Method not found: ${message.method}` });
});

function reply(id, result, error) {
  if (id === undefined) return; // a notification needs no answer
  const message = error
    ? { jsonrpc: "2.0", id, error }
    : { jsonrpc: "2.0", id, result };
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
