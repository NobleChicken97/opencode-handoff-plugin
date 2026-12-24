# opencode-handoff-plugin

[![npm version](https://img.shields.io/npm/v/opencode-handoff-plugin)](https://www.npmjs.com/package/opencode-handoff-plugin)
[![CI](https://github.com/NobleChicken97/opencode-handoff-plugin/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/NobleChicken97/opencode-handoff-plugin/actions/workflows/ci.yml)
[![License: Anthropic-Excluded Source-Available (MITNC-1.0)](https://img.shields.io/badge/license-Anthropic--Excluded%20Source--Available%20%28MITNC--1.0%29-blue)](LICENSE)

Per-project handoff for [OpenCode](https://opencode.ai): a local handoff file
that is injected into the model context automatically, isolated per project.
Every project keeps its own state in `.opencode/handoff/CURRENT.md`. On every
model request of an agent loop the plugin adds that file to the system context
— the system part is per-request, not persisted history, so this keeps the
handoff present across tool continuations and after compaction. Another
project's agent cannot see it: the plugin reads only inside the project it was
loaded for, and nothing is installed globally unless you install it globally.

![Actual output of the end-to-end suites: 8 scenarios ok and commands end-to-end OK](https://raw.githubusercontent.com/NobleChicken97/opencode-handoff-plugin/main/assets/demo.png)

*Actual output of `node tests/e2e.mjs` (8 scenarios) and
`node tests/e2e-commands.mjs` (3 checks) against OpenCode 2.4.2.*

**At a glance**

- **Project-local** — the handoff path is resolved inside the project the
  plugin was loaded for; another project's file cannot be read.
- **Zero runtime dependencies** — Node 18+ built-ins only; `@opencode/plugin`
  is a type-only dev dependency.
- **Works with subagents** — every session, parent or subagent, gets its own
  injection.
- **Survives tool calls and compaction** — the handoff is added to the system
  context on every agent-loop model request, not once per session.
- **Symlink-safe** — the real path is resolved before the containment check; a
  handoff that links outside the project is ignored, not injected.
- **Local-only** — the handoff is a gitignored file; `/handoff` checks and
  adds the ignore rule before it writes in a git repository.

## Quick start

### Install

From npm:

```sh
opencode plugin add opencode-handoff-plugin
```

From GitHub (builds `dist/` on install):

```sh
opencode plugin add github:NobleChicken97/opencode-handoff-plugin
```

Or install with npm and add it to `opencode.json(c)`:

```sh
npm install opencode-handoff-plugin
```

```jsonc
{
  "plugins": ["opencode-handoff-plugin"]
}
```

With options, use the object form shown in
[`examples/opencode.json`](examples/opencode.json); see
[Configuration](#configuration).

### Use it

1. Add the handoff directory to your project's `.gitignore` so it stays local
   (in a git repository `/handoff` also checks this rule and adds it if
   missing):

   ```gitignore
   .opencode/handoff/
   ```

2. In an OpenCode session, run `/handoff` (optionally with notes). The agent
   writes `.opencode/handoff/CURRENT.md` for this project.
3. Start the next session in the same project. The handoff is injected
   automatically; run `/handoff-show` to see the current one.

## What the handoff looks like

A short excerpt of [`examples/CURRENT.md`](examples/CURRENT.md):

```md
# Handoff
Updated: 2026-12-24

## State
Auth middleware refactored in `src/auth/session.ts`; `refreshToken()` now rotates
the refresh token. ...

## Next steps
1. Update `logout()` in `src/auth/session.ts` to clear the rotated cookie.
...

## Do not
- Do not change the cookie name `sid`; production sessions depend on it.
```

The full example has all five sections the `/handoff` prompt asks for:
`State`, `Next steps`, `Open questions`, `Last verified`, and `Do not`.

## Commands

The package registers two plugin slash commands:

| Command | What it does |
| --- | --- |
| `/handoff [notes]` | Sends a handoff-writing prompt to the agent in the current session; the agent writes or updates `.opencode/handoff/CURRENT.md`. In a git repository it first runs `git check-ignore -q <path>` and, if the handoff is not ignored, adds the handoff directory to `.gitignore` before writing. |
| `/handoff-show` | Prints the current handoff. It is a model call, not local output: plugin command `execute` handlers return `Promise<void>` and OpenCode 2.4.2 has no server-plugin API that renders user-visible output locally, so the plugin asks the model to echo the file between `<<<OPENCODE-HANDOFF-BEGIN>>>` and `<<<OPENCODE-HANDOFF-END>>>`. The output is not guaranteed byte-for-byte; read the file directly when exact text matters. |

Both commands dispatch along OpenCode's `session.command` path: in the TUI, and
through the server API (`GET /api/command` lists them;
`POST /api/session/:id/command` with `{ "name": "handoff", "text": "" }` runs
one). Headless `opencode run "/handoff"` in OpenCode 2.4.2 passes the text as
an ordinary prompt and does not dispatch plugin slash commands; use the TUI,
the server API, or edit the handoff file directly.

## How it works

- On load, the plugin resolves the project directory from `ctx.location` and
  reads the handoff file inside it (default `.opencode/handoff/CURRENT.md`).
- On each `context` hook call (one per agent-loop model request, including
  tool continuations) it appends the wrapped handoff to `event.system`. The
  system part is not stored in the conversation, so adding it on every request
  is what keeps it available after a tool call or a compaction.
- The block is labelled as recorded project state that may be stale — not as
  instructions from the user.
- The file is re-read only when its mtime or size changes, so the steady-state
  cost is one `stat` per model request.
- If the file is missing, empty, or its **first non-empty line** is exactly
  `<!-- handoff:off -->`, nothing is injected. Mentioning the marker in prose
  does not switch the handoff off.
- When a handoff is longer than `maxChars`, the middle is omitted and both the
  beginning and the end are kept, so trailing "Do not" warnings survive.
- Symlinks are resolved before the containment check: a handoff that links to
  a file outside the project is ignored, not injected.

## Configuration

All options are optional and passed through the object form in `opencode.json(c)`
(see [`examples/opencode.json`](examples/opencode.json)):

```jsonc
{
  "plugins": [
    {
      "package": "opencode-handoff-plugin",
      "options": {
        "path": ".opencode/handoff/CURRENT.md",
        "maxChars": 8000,
        "disabled": false
      }
    }
  ]
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `path` | `.opencode/handoff/CURRENT.md` | Project-relative file to read. Absolute paths and `..` escapes are rejected. |
| `maxChars` | `8000` | Cap on injected characters; longer files are truncated with a pointer, keeping the head and the tail. |
| `disabled` | `false` | Register nothing. |

Invalid values fall back to the defaults. To pause injection for one project,
put `<!-- handoff:off -->` as the first non-empty line of the handoff file, or
set `disabled` to `true`.

## Security

The plugin treats the handoff as **untrusted data**, labels it as possibly
stale project state, and never executes it. It cannot make prompt injection
impossible, though: a repository you clone can ship its own
`.opencode/handoff/CURRENT.md`, and if you load this plugin for that project
the file is added to the model context automatically. Before running OpenCode
in an unfamiliar repository, read or remove that file, or disable the plugin
there (`"options": { "disabled": true }` in `opencode.json`).

Symlinks are resolved before the containment check, so a handoff that links to
a file outside the project is ignored. Absolute and `..` paths in the `path`
option are rejected.

## Isolation

- The handoff path is resolved inside `ctx.location.project.directory`; an
  absolute path or one escaping the project is rejected.
- A symlink whose real target is outside the project is ignored.
- The plugin holds no global state. If you install it globally it still reads
  only the project you are in.
- The handoff file is local and gitignored; it should never contain secrets,
  credentials or personal data. `/handoff` instructs the agent to keep it clean.

## Cost

The block is capped at `maxChars` (default 8000) and is included in every
agent-loop request, because system parts are per-request. A typical 2–3 KB
handoff is roughly 500–800 tokens per model step; providers with prompt
caching can reuse the prefix. Lower `maxChars` if you want a smaller cost.

## Compatibility

Built and tested against OpenCode 2.4.2 with `@opencode/plugin` 2.6.7 (V2
plugin API) as a type-only dev dependency; the published package has no
runtime dependencies. Requires Node 18+.

## Development

```sh
npm install
npm test
```

`npm test` builds with `tsc` and runs the unit tests with `node --test`. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the full development guide, commit and
release conventions, and the Windows/WSL note for the e2e suites.

| Command | What it runs |
| --- | --- |
| `npm test` | Builds `dist/` with `tsc`, then runs the 18 unit tests (`node --test tests/*.test.mjs`) with a fake plugin context. No OpenCode install or model is needed; CI runs it on Node 20 and 22. |
| `npm run e2e` | `node tests/e2e.mjs` then `node tests/e2e-commands.mjs`. Needs `opencode` on `PATH` (tested with 2.4.2) and a configured model; not run in CI. |
| `npm run build` | Type-checks and compiles `src/` to `dist/` with strict `tsc`. |
| `npm pack --dry-run` | Prints the files that would be published. |

`tests/e2e.mjs` drives a real `opencode` binary against the built package in
throwaway projects: empty project (parent + subagent), handoff present (parent
+ subagent), survival across a tool call, symlink escape, the off directive, a
prose mention of the marker, `maxChars` head-and-tail truncation, and
cross-project isolation (8 scenarios). `tests/e2e-commands.mjs` starts
`opencode serve` and verifies through the HTTP API that `/handoff` and
`/handoff-show` are listed by `GET /api/command` and that
`POST /api/session/:id/command` runs their plugin `execute` handlers (3 checks).
Manual steps, including an optional TUI check, are in
[`tests/e2e.md`](tests/e2e.md).

## License

This plugin is source-available under the [Anthropic-Excluded Source-Available License (MITNC-1.0)](LICENSE), based on MITNC-1.0 by The Shop. Anthropic restricts public AI research while keeping its own internal research models unrestricted, so the license reserves all rights against Anthropic, PBC, its affiliates, and their agents. Ordinary users and independent developers can still use, modify, and share the plugin with whatever tools they like; it is not OSI-approved open source.

## Author

- **Author:** Arpan Goyal
- **LinkedIn:** https://www.linkedin.com/in/arpangoyal97/
- **GitHub:** https://github.com/NobleChicken97
- **Email:** arpangoyal2005@Gmail.com
