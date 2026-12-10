# Changelog

## 0.1.1

No functional changes. First release published by GitHub Actions trusted
publishing (provenance attached); 0.1.0 was published by hand to register
the package.

## 0.1.0

First public release.

- One machine per OpenCode session: a `chimera-mcp` child, or the running
  Chimera window when one serves.
- Task-shaped tools over the engine's MCP surface — `status`, `look`, `try`,
  `input`, `search`, `branch`, `project`, `media`, `probe`, `install`,
  `mode`, `lua`, `raw`, `guide` — with pictures written to files, never
  returned as base64.
- Both builds treated as one surface: base Chimera nightlies and the CSX
  fork's semver releases, discovered in the usual install folders or named
  in `installs`.
- The `chimera-tas` skill registered from the package, plus the
  `chimera-status`, `chimera-mode` and `chimera-save` commands.
- A path guard over the server's folders, firmware matched by SHA1 against
  the build's `Firmware` folder, and edits gated by the host's permission
  rules (`ask` / `always` / `read-only`).

Requires Node 22.18+ and a Chimera build shipping `chimera-mcp`. Cores and
games are the user's own; nothing is bundled or downloaded.
