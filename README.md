# hivemindos-memory

One command that points **Claude Code**, **Cursor**, and **Codex** at the
HivemindOS SuperAgent shared-memory MCP server:

```
https://api.hivemindos.app/mcp
```

That is the whole job. This is a small, memory-only setup tool — it exists so
you can wire the same shared memory into all three clients at once without
hand-editing three config files in three different formats.

> **How this relates to the official tooling:** HivemindOS already ships an
> official `hive` CLI covering the broader platform. This package does not
> replace it and does not try to. It is a narrow, single-purpose helper for
> one setup step — shared-memory MCP config for these three clients — and it
> is happy to sit alongside the official CLI.

## Safety first

- **Dry-run is the default.** Running with no flags only prints what *would*
  change. Files are written only when you pass `--write`.
- **No secrets are ever written.** The endpoint uses **OAuth sign-in** in the
  client, so there is no API key or token to paste, store, or leak. The only
  thing written is the endpoint URL (plus `"type": "http"` for Claude Code).
  No `headers`, no `env`, no credentials — and the tool never asks for any.
- **Existing config is merged, not replaced.** Other MCP servers and other
  settings in your files are preserved.
- **Backups before edits.** Before an existing file is modified, a copy is
  saved next to it as `<file>.bak-<timestamp>`.
- **Idempotent.** Run it again and already-configured clients are detected
  and left exactly as they are — no rewrites, no extra backups.
- **All-or-nothing preflight.** Every selected config is read and validated
  before anything is written. If one file is invalid JSON (or a Codex config
  uses a form this tool won't rewrite, see Limitations), the tool stops,
  explains, and writes nothing.
- **Nothing else is touched.** No wallets, no signing, no trading, no network
  calls, no dependencies. It reads and writes three local config files, and
  only with `--write`.

## Quick start

From this directory (Node.js 18 or newer, no dependencies to install):

```sh
# 1. Preview — writes nothing
node bin/hivemindos-memory.js

# 2. Apply
node bin/hivemindos-memory.js --write
```

If you link or install the package so the `hivemindos-memory` binary is on
your `PATH` (for example `npm link` in this directory), the same commands are:

```sh
hivemindos-memory            # dry-run preview
hivemindos-memory --write    # configure all three clients
```

Then restart (or reload) each client and complete the **OAuth sign-in**
prompt on first connection. That sign-in is what gives the client access to
your shared memory — there is no key to copy into any config file.

## What gets configured

| Client      | File                          | Entry written                                            |
| ----------- | ----------------------------- | -------------------------------------------------------- |
| Claude Code | `~/.mcp.json`                 | `mcpServers.hivemindos = { "type": "http", "url": "https://api.hivemindos.app/mcp" }` |
| Cursor      | `~/.cursor/mcp.json`          | `mcpServers.hivemindos = { "url": "https://api.hivemindos.app/mcp" }` |
| Codex       | `~/.codex/config.toml`        | `[mcp_servers.hivemindos]` with `url = "https://api.hivemindos.app/mcp"` |

### Claude Code: the registration command

Claude Code can register the server itself, and that is the recommended way
to set it up there. The tool prints this command on every run that includes
Claude Code:

```sh
claude mcp add --transport http hivemindos https://api.hivemindos.app/mcp
```

Run it once; Claude Code handles the rest, including the OAuth sign-in when
it first connects. The `~/.mcp.json` entry the tool writes is the file-based
equivalent (`.mcp.json` is Claude Code's project-style config format) — keep
it as a portable starting point, copy it into a project root for per-project
scope, or skip the file entirely with `--only cursor,codex` and rely on the
command above.

## Options

```
Usage: hivemindos-memory [--write] [--only claude,cursor,codex] [--home <dir>]
```

| Flag              | Meaning                                                                 |
| ----------------- | ----------------------------------------------------------------------- |
| `--write`         | Actually write the config files. Without it, the run is a dry-run.     |
| `--dry-run`       | Explicitly select dry-run (already the default).                        |
| `--only <list>`   | Configure only a comma-separated subset: `claude`, `cursor`, `codex`. May be repeated. |
| `--home <dir>`    | Use `<dir>` as the base directory instead of your home directory. Mainly for tests and sandboxes. |
| `-h`, `--help`    | Show help.                                                              |
| `-v`, `--version` | Show the version.                                                       |

Examples:

```sh
hivemindos-memory --write --only cursor,codex   # leave Claude Code to the command above
hivemindos-memory --only claude                 # preview just the Claude Code change
hivemindos-memory --home /tmp/sandbox --write   # write into a sandbox home (testing)
```

Exit codes: `0` success (including "already configured"), `1` a config file
could not be read/parsed or a write failed, `2` usage error.

## How merging works

- **JSON files** (`~/.mcp.json`, `~/.cursor/mcp.json`) are parsed and merged:
  other top-level keys and other entries under `mcpServers` are kept as-is;
  only the `hivemindos` entry is added or corrected. If that entry already
  points at the endpoint, the file is not touched at all.
- **Codex TOML** (`~/.codex/config.toml`) is edited line-wise: the
  `[mcp_servers.hivemindos]` section is appended if missing, its `url` line
  is corrected in place if wrong, and every other line — other sections,
  other servers, comments — is preserved verbatim.
- Writes go to a temporary file in the same directory and are renamed into
  place, so an interrupted run cannot leave a half-written config.

## Limitations

- If `~/.codex/config.toml` defines its MCP servers with an inline table
  (`mcp_servers = { ... }`) or dotted keys (`mcp_servers.hivemindos.url = ...`),
  the tool refuses to rewrite it rather than risk a conflicting definition.
  Add the section by hand in that case:

  ```toml
  [mcp_servers.hivemindos]
  url = "https://api.hivemindos.app/mcp"
  ```

- A JSON config that is not valid JSON, or whose `mcpServers` is not an
  object, stops the run before anything is written. Fix or move that file,
  then re-run.

## Development

```sh
npm test   # node:test suite; every test runs against a temporary home directory
```

The tests cover: dry-run writing nothing (empty and pre-existing configs),
`--write` creating all three configs secret-free, merging while preserving
other servers with backups of the originals, idempotent re-runs, correcting
a wrong Codex URL, `--only` scoping, invalid JSON aborting untouched, and
usage errors.

## License

MIT — see [LICENSE](LICENSE).
