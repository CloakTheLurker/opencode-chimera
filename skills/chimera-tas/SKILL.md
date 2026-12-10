---
name: chimera-tas
description: Frame-based TAS work in Chimera through the chimera_* tools. Use when a session is asked to improve, analyse or verify a tool-assisted speedrun in Chimera, to inspect input frame by frame, to search memory, to branch and compare runs, or to open a game or project and drive it. Covers both builds (Chimera base and the CSX fork) and both kinds of session (attached to a window, or a windowless machine of the agent's own).
---

# Working on a TAS in Chimera

Chimera is a frame-based emulator with TAStudio: a movie is input lines, one a
frame, and every frame can be run, looked at, changed and undone. The plugin
gives you that machine as tools. This file is the method; the tools are the
engine.

## The tools

Pinned, always in view: `chimera_status`, `chimera_look`, `chimera_try`. The
rest sit behind Code Mode's search, in the `chimera` namespace (call them as
`tools.chimera.<name>({...})` inside an `execute` script, or `chimera_<name>`
when a tool is offered directly).

| Tool | Use it to |
| --- | --- |
| `guide` | This method, as text. Read it before the first edit, and again after a compaction. |
| `status` | Frame, movie length, paused, unsaved, changes allowed, picture size, branches. |
| `look` | One iteration's eyes: input lines around the frame with lag marked, plus a picture file. `layers: "with_lua"` adds what Lua draws (window only). |
| `try` | Write input from a frame for N frames, run them, compare watches, and say what changed. The workhorse. `extend: true` adds the empty frames a fresh game starts without. |
| `input` | Edit input without running: set lines, press buttons, insert or delete frames. |
| `search` | RAM search: start, filter, results, undo; base's `search_steps` for several rounds at once. |
| `branch` | Save, list or load a branch. |
| `project` | Cores and what one declares, create a project, save, close. Opening a project or game by path, and exporting a movie, belong to the windowless machine. `open_game` takes `game` and puts each file in the slot its extension fits, as `describe_core` lists them. |
| `media` | Pictures on a schedule (`capture_series`), for a sweep. |
| `probe` | Base only: try input without touching the movie (`try_input`). |
| `install` | Which build is running, and switch between them. |
| `mode` | Switch between the window and a windowless machine. |
| `lua` | The window's Lua Console: run Lua, list functions, read the console, start or stop a script. |
| `raw` | One engine tool, unchanged, when a composite does not cover it. |

One `execute` call should be one experiment: status, a look, a try, a compare,
in one script. Each separate call costs a round trip; a loop written in
TypeScript inside `execute` costs one.

## The loop

1. `status` — where is the machine, is it paused, is anything unsaved.
2. `look` — read the picture file and the input around the frame. Say what you
   see, not what you assume.
3. Change one thing: `input` for a known edit, `try` for an experiment.
4. Run and compare: `try` returns the watches that changed and the frames they
   changed on. A watch that never changes is not evidence; add another.
5. Keep or undo: `branch` to keep a candidate, `input`/`try` again to replace,
   `raw { "tool": "undo" }` for the last step.
6. Before a risky experiment, `branch` — and again before you leave the machine.

Read the frames, do not guess them. A picture that is blank, an input line that
never polls, a watch that stays constant: each is a fact to check before
drawing a conclusion, not after.

## Input lines and lag

`get_input` answers a key and lines like `|.D......|`. One character a column,
a column per control in key order, `|` at both ends. `look` renders them with
frame numbers, and marks the lines whose `polled` is false: the machine did not
run that line's input, so writing to it changes nothing until the movie's lag
structure changes. Editing a line before the current frame does not retro-fix
lag; it can move it.

## Frames, saved states and going back

- `seek` backward restores a saved state; the frames after it are then
  **unproven** until something runs them. Never compare a frame reached by a
  backward seek with one that was played to reach it.
- `advance_until` plays every frame in between; it is how you prove a frame
  rather than jump to it.
- Editing input before the current frame drops the saved states after it, as
  editing by hand does. The frame stays, the states do not.
- Changing the movie's length (`insert_frames`, `delete_frames`, or a `try`
  past the end) shifts every branch and every saved state after it.

## Branches and saving

- `branch { action: "save" }` before an experiment you might keep, and before
  you stop. A branch is cheap; a lost run is not.
- In a windowless session a branch keeps the input and the frame, not the
  machine's state: loading one replays its input to its frame. Do not treat a
  headless branch as a snapshot of RAM.
- `project { action: "save" }` writes the project where it was saved; a save
  over an existing file needs `overwrite` when the path is named.
- In a window, the engine keeps its own branch of the movie before the first
  change of a server session, so the person can go back. A windowless machine
  keeps none. Neither is a plan: save your own branch.

## Two builds, one surface

| | Chimera base | CSX fork |
| --- | --- | --- |
| `try` | same | writes the movie |
| `probe` | `try_input`: tries input and puts the machine back | absent |
| `search` | adds `search_steps`, `previous`, and a `changed` comparison | six comparisons, no `changed` op; "what changed" is `not_equal` with no value |
| Extras | `snapshot`/`restore`, `freeze`/`unfreeze`, `trace_cpu`, `trace_memory`, `diff_memory` | none |
| `status` | names buttons when `controls` is asked for | always names buttons |

The plugin asks the server what it lists and passes the right parameters, so
schemas are the same for you either way. What you must remember is the
semantics: `probe` exists on base and is a free experiment there; on the fork
every experiment is a real edit, and `branch` is the way back. `status` says
the build. `install { action: "list" }` shows every build found; `install
{ action: "use", install: "<label>" }` switches, and refuses while a machine
has unsaved input.

## A window or a machine of your own

- **Window**: a person is watching TAStudio. They open the project (File > Open),
  or `project { action: "create" }` makes one; `close` closes it as File > Close
  does. Your edits appear in the piano
  roll with an "Agent: ..." undo step. Changes are refused until that person
  ticks the box in Tools > MCP Server...; the refusal is the server's own
  sentence, and you cannot tick it. Lua (the `lua` tool), markers of the movie's
  own, `create_project`, and the Lua layer of a picture exist only here. Lua
  answers with no project open: `lua_functions` and a plain line work before a
  machine is loaded. A window takes one agent at a time: if another session
  holds it, `auto` takes a machine of its own instead, and a pinned window says
  who holds it.
- **Headless**: the machine is yours. One machine at a time: opening another
  closes the one before without saving it. No Lua, no TAStudio markers, no
  project creation (`open_game` instead), firmware by path, and a project's
  files are checked against its recorded hashes. Absolute paths only, inside
  the folders the server was started with (the games folder, the work folder,
  the cores folder, and the build's own `Firmware` folder when it has one).
  `describe_core` names the firmware ids a core wants; point each at a file in
  one of those folders, e.g. a CSX bundle's
  `Firmware/Sonic_Knuckles_wSonic3.bin` for `sonic3air`. Unmapped ids are
  matched in the build's `Firmware` folder by SHA1 for the settings in force
  (`open_project` uses the core and settings the saved project records),
  and the answer says what was filled. A `.zip` no slot takes is unpacked
  into the work folder and its fitting entry opened, likewise reported.
  `chimera_status` says which channel this session has.

Never assume the channel: read it. A worked command that needs Lua fails in one
sentence headless and runs in the window.

## Pictures and artifacts

`look` writes each picture to a file under the session's artifact folder
(`.chimera/shots/<session>/` by default) and answers the path; read that file
with `read`. `media` writes a whole series to a folder. A picture is small; a
series is many files, so name the folder and read the ones that matter.

## Refusals

- "The Chimera plugin is read-only": the person set `allow: "read-only"`. Read
  and report; say which option allows edits instead of retrying.
- A permission ask: the host shows the call when the config holds a rule for
  `chimera.edit` (on this machine it does, for `chimera_*`); if the person
  denies it, do not retry the same edit. Ask what they want instead, or propose
  a smaller one. Without such a rule the host answers allow, and the engine or
  the window's tick box is the only gate.
- "The window's tick box": the person must tick Tools > MCP Server... in
  Chimera. Say so, once, and continue with looks until they do.
- The engine's own refusal (a path, a missing core, a frame past the end) is
  the engine's wording and is accurate. Act on its sentence; do not rephrase it
  into a guess.

## What this is not

- **TASVideos.org is off limits.** No page, no route, no timing, no data from
  it. The plugin refuses any tool call that names the site, so do not reach for
  it and do not ask a search engine for it. The run is judged from the machine:
  its input, its memory, its pictures.
- **No cores and no games ship with the plugin.** Core files are provided by the
  user, not bundled with Chimera; the plugin points the server at a cores folder
  (`cores`, or the one beside the build's `chimera-mcp`) and never fetches one.

## A checklist before you stop

- The machine is on the frame you claim, and it was played there, not sought.
- The candidate is in a branch, and you know its number.
- The project is saved if you changed it, or you said why not.
- The numbers you report came from a tool answer in this conversation, not
  from memory of an earlier run.
