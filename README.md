# opencode-chimera

An OpenCode plugin that puts [Chimera](https://github.com/ToolAssisted-run/chimera)'s
MCP server in front of a model as a handful of task-shaped tools, for two kinds
of work:

- **Tool-assisted speedruns**: look at a frame, change input, run frames, see
  what moved, keep a branch, compare candidates.
- **Emulation debugging**: read and write memory, watch a value, step frames,
  take a picture, and find out why a game behaves as it does.

Chimera itself already speaks MCP. What it does not do is speak the way a model
works: 40 tools in the windowless server (58 in base, 44 in a window), a
protocol for each, and one machine for the whole process. The plugin is the
translation layer: one call is one experiment, one session is one machine, and
every answer is text a model can act on plus a picture written to a file.

## What it does

- **One machine per session.** Each OpenCode session gets its own `chimera-mcp`
  child, or attaches to the running window when one is there. Two sessions do
  not fight over one movie.
- **Composites instead of primitives.** `try` writes input, runs it, compares
  watches, reports the lines that changed and saves a branch — one call. `look`
  gives the frame, the input around it with lag marked, and a PNG path.
- **Pictures never travel as base64.** Every image is written to the session's
  shots folder and returned as a path, which is what a model can actually open.
- **A path guard.** A windowless server only reads the folders it was started
  with (`files`, the work folder, the build's cores, and the build's own
  `Firmware` folder when the bundle ships one); the plugin checks every path it
  sends and names the allowed folders when it refuses. A CSX bundle's BIOS files
  are therefore usable as they sit, without copying them into a project — and
  when a core declares firmware ids, `open_game` and `open_project` match
  them against that folder by SHA1 (then exact name, then stem) for the
  settings in force, unless the caller maps them by hand.
- **Both builds.** Base Chimera (`bin/`, `Cores/`) and the CSX fork
  (`chimera-csx`, cores in `dll/`, `Cores/`) are discovered and treated as
  one surface, with the argument differences the two have.
- **Host-shaped results.** Every tool declares an output schema (the host
  refuses a result carrying `output` without one) and registration cleans
  each output to a JSON value, dropping absent fields — the text content a
  model reads is unchanged. `test/output.test.ts` pins both halves.

## Tools

| Tool | What it is for |
| --- | --- |
| `status` | Frame, movie length, paused, unsaved, changes allowed, picture size, branches. |
| `look` | The frame: picture file, input lines around it, lag marked. |
| `try` | One experiment: press or set input, run, compare watches, branch. |
| `input` | Edit input without running: set lines, press, insert or delete frames. |
| `search` | RAM search: start, filter, results, undo. |
| `branch` | Save, list or load a branch. |
| `project` | Cores, open a project or game, save, export the movie, close. |
| `media` | Pictures on a schedule, for a sweep. |
| `probe` | Base only: try input without touching the movie. |
| `install` | Which Chimera build is running, and switch builds or releases. |
| `mode` | Switch between the window and a machine of the agent's own. |
| `lua` | The window's Lua console, for what the tools do not cover. |
| `raw` | One engine tool, unchanged, when a composite does not fit. |
| `guide` | The method as text (`skills/chimera-tas/SKILL.md`), for a model whose skill list does not take plugin skills. |

The same method is registered as a skill and as three commands:
`chimera-status`, `chimera-mode`, `chimera-save`.

## Builds and versions

The plugin finds every Chimera on the machine and names what each folder is:

| Repo | Tagging | Example folder |
| --- | --- | --- |
| `ToolAssisted-run/chimera` (base) | nightly releases, each naming its commit | `chimera-win-x86_64-f269f7f6` |
| `CloakTheLurker/chimera-csx` (fork) | semver releases `1.0.0` … `1.7.1`, pre-releases before that, `nightly-*` tags | `chimera-csx-1.7.1` |

A folder named after a release answers to that version: `install use "1.7.1"`
and `install use "1.7.0"` choose those builds without the folder name. A folder
named after a commit answers to the commit (`f269f7f6` is the base nightly of
2026-12-06). A checkout's `build/` folder is named `build` and is no release.
Kinds rank base first, then the fork; within a kind the newest release
ranks first — explicit folders are only a tiebreak — while naming a
release still pins exactly that release.

Builds differ in behaviour, not in tool names:

- A fresh game opens with a movie of **no frames**; `try` adds the frames it
  needs when `extend` is given.
- `open_game` takes `core` and a **slot map** (`files`), not a typed game file:
  the plugin reads `describe_core` and puts each file in the slot its extension
  fits. A `.zip` fits no slot unless the core's slot declares `zip` (FBNeo
  does); a zip no slot takes is unpacked by the plugin into
  `work/unzipped/<zip>/<entry>` and the entry a slot takes is opened
  instead, with the extraction reported in the answer.
- 1.7.0 ships no Stella (1.0.0 does); Gambatte needs a boot ROM unless
  `settings: { bootRom: "off" }`.
- A window lists Lua and `create_project`, and refuses `open_project`,
  `open_game`, `export_movie` and `close`; the plugin says so before the call.

## Install

Add the package from npm to `opencode.jsonc`:

```jsonc
{
  "plugins": [
    {
      "package": "opencode-chimera",
      "options": {
        "mode": "auto",          // attach to a window if one serves, else headless
        "allow": "ask",          // or "always", or "read-only"
        "install": "csx",        // a kind, a release, a commit, or a folder name
        "installs": [
          "C:/Users/you/Documents/chimera-csx-1.7.1",
          "C:/Users/you/Documents/chimera-win-x86_64-f269f7f6"
        ],
        "files": ["C:/Users/you/Documents/Roms"]
      }
    }
  ]
}
```

With no `installs` given, the plugin scans the usual places itself — the
user's Documents and Downloads, and `C:/` on Windows — for folders named
after Chimera builds, and a fresh session starts on the newest release it
finds. A clone of this repo works the same way by path instead of name:
`"package": "C:/path/to/opencode-chimera"`. Chimera itself is separate —
install a build (see [Builds and versions](#builds-and-versions)) and point
`installs` at it, or at the folders where your builds live.

`ask` only asks when the host has a rule that names it, because OpenCode answers
`allow` for any action no rule mentions:

```jsonc
{ "permissions": [{ "action": "chimera.edit", "resource": "chimera_*", "effect": "ask" }] }
```

A fresh session starts on the newest release of the kind its `install`
option names — with no preference, the newest base, then the newest fork.
`install` moves a session, stopping its server first; a machine with
unsaved changes is refused until it is saved.

## What it does not do

- **No cores, no games.** Core files are provided by the user, not bundled with
  Chimera: the plugin points the server at a cores folder (`cores`, or the one
  beside the build's `chimera-mcp`) and never ships or downloads one.
- **No TASVideos.org.** The plugin refuses a call that names the site — at its
  tool hook and on the Code Mode script — and a `webfetch` deny rule stops the
  host's own fetch of it. Where a host runs everything inside an `execute` tool
  a plugin cannot reach, the rule is also written into the method a model reads.
  The run is judged from the machine: its input, its memory, its pictures.
- **No engine changes.** A missing engine tool goes to Chimera as a new tool for
  every client, not into a plugin workaround.

## Requirements

- Node 22.18 or newer (the plugin is TypeScript, run as such).
- An OpenCode build that loads plugins with options (`@opencode/plugin` 2.x).
- A Chimera build with `chimera-mcp` (a base nightly, or the fork from 1.0.0).

## Development

```bash
npx tsc --noEmit
node --test --test-concurrency=1 test/*.test.ts
CHIMERA_LIVE=1 node test/live-smoke.ts   # needs a real build on this machine
```

`test/fake-server.mjs` is an MCP server that answers like the engine, including
the refusals measured on real builds; the suite drives the tools through it. The
live smoke runs the same steps against the installed builds.
