# opencode-handoff-plugin

[![npm version](https://img.shields.io/npm/v/opencode-handoff-plugin)](https://www.npmjs.com/package/opencode-handoff-plugin)
[![CI](https://github.com/NobleChicken97/opencode-handoff-plugin/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/NobleChicken97/opencode-handoff-plugin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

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
- **Zero runtime dependencies** — Node 20+ built-ins only; `@opencode/plugin`
  is a type-only dev dependency.
- **Works with subagents** — every session, parent or subagent, gets its own
  injection.
- **Survives tool calls and compaction** — the handoff is added to the system
  context on every agent-loop model request, not once per session.
- **Symlink-safe** — the real path is resolved before the containment check; a
  handoff that links outside the project is ignored, not injected.
- **Local-only** — the handoff is a gitignored file; `/handoff` checks and
  adds the ignore rule before it writes in a git repository.
- **Skips tracked handoffs** — if git tracks the handoff file, nothing is
  injected and a warning is logged once per change. A committed handoff in a
  cloned repository therefore does not load. The tracked check and HEAD lookup
  run fresh on every request (no TTL cache), so `git add` is honored
  immediately.
- **Works with `opencode run`** — a prompt hook rewrites a literal
  `/handoff [notes]` or `/handoff-show` prompt at admission to the same prompt
  the slash commands send; prose mentions and already-built prompts are left
  untouched.
- **Staleness warning** — `/handoff` asks the agent to record
  `Commit: <short-hash>` in `## State`; injection appends a `STALE:` note when
  HEAD has moved since that commit.
- **Secret safety net** — before injecting, the raw file is scanned for common
  secret shapes and private keys; a match skips injection and logs the kind
  with a masked hint, never the value. Best effort, not a guarantee.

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

From GitHub Packages (a scoped mirror, `@noblechicken97/opencode-handoff-plugin`,
published alongside the npm package). GitHub Packages requires authentication
even though the package is public, so configure a token with `read:packages`:

```sh
npm config set @noblechicken97:registry https://npm.pkg.github.com
npm login --registry=https://npm.pkg.github.com   # GitHub username + PAT (read:packages)
npm install @noblechicken97/opencode-handoff-plugin
```

Prefer the unscoped npm package unless your setup already uses GitHub Packages;
the mirror exists for environments that source packages from GitHub only.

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
| `/handoff [notes]` | Sends a handoff-writing prompt to the agent in the current session; the agent writes or updates `.opencode/handoff/CURRENT.md`. In a git repository it first runs `git check-ignore -q <path>` and, if the handoff is not ignored, adds the handoff directory to `.gitignore` before writing. It also resolves the current HEAD short hash and asks the agent to write `Commit: <short-hash>` in `## State` (or state that there is no git HEAD) so later injection can warn when the commit has moved. |
| `/handoff-show` | Prints the current handoff. There is no verified local-output path for this command: server-plugin `execute` returns `Promise<void>`, the server plugin context exposes no `session.shell` (the HTTP `/api/session/:id/shell` endpoint does show exact output with no model turn, but plugins cannot call it), `session.synthetic` starts a model turn, and a TUI-plugin slash command with the same name is shadowed by the server command. The plugin therefore asks the model to echo the file between `<<<OPENCODE-HANDOFF-BEGIN>>>` and `<<<OPENCODE-HANDOFF-END>>>`; the echo is not guaranteed byte-for-byte. Read the file directly when exact text matters. |

Both commands dispatch along OpenCode's `session.command` path: in the TUI, and
through the server API (`GET /api/command` lists them;
`POST /api/session/:id/command` with `{ "name": "handoff", "text": "" }` runs
one). Headless `opencode run "/handoff"` and `opencode run "/handoff <notes>"`
and `opencode run "/handoff-show"` also work: OpenCode admits those prompts
without dispatching plugin slash commands, so the plugin's `prompt` hook
rewrites the literal prompt (trimmed `/handoff` followed by notes, or exactly
`/handoff-show`) into the same prompt the command's `execute` sends, keeping
any attachments. Built prompts, prose that merely mentions `/handoff`, and
other slash names are not rewritten.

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
  cost is one `stat` per model request, plus one `git ls-files` tracked check
  and one `git rev-parse` HEAD check (no time-based cache: a `git add` or a
  moved HEAD is visible on the very next request).
- If the file is missing, empty, or its **first non-empty line** is exactly
  `<!-- handoff:off -->`, nothing is injected. Mentioning the marker in prose
  does not switch the handoff off.
- Before injecting, the plugin runs `git ls-files --error-unmatch -- <path>`
  in the project directory (as an argument array, never through a shell). A
  tracked file is **not** injected and a warning is logged once per change:
  `[opencode-handoff] skipped: the handoff file is tracked by git (<path>); keep it local and gitignored`.
  A non-zero exit (untracked, not a git repository, or git missing) proceeds
  as untracked. The check runs on every context hook call, with no TTL cache,
  so a handoff added to the index is skipped on the next request.
- The raw handoff is then scanned for common secret shapes (see
  [Secret scan](#secret-scan)); a match skips injection and logs the kind with
  a masked hint, never the value.
- Parsing a recorded `Commit: <short-hash>` line and comparing it with the
  current HEAD short hash adds a staleness note before the `Source:` line when
  they differ: `STALE: written at commit <old>; HEAD is now <new> — re-check before trusting the state above.`
  When the file has no `Commit:` line, or the project is not a git repository
  (or has no commits), no note is added. `/handoff-show` is unaffected.
- When a handoff is longer than `maxChars`, the middle is omitted and both the
  beginning and the end are kept, so trailing "Do not" warnings survive.
- Symlinks are resolved before the containment check: a handoff that links to
  a file outside the project is ignored, not injected.
- A `prompt` hook rewrites a literal headless prompt (`/handoff`, `/handoff`
  plus notes, or exactly `/handoff-show`) at admission into the same text the
  corresponding command sends, preserving `files`, `agents` and `skills`.
  Commands that call `ctx.session.prompt` with an already-built prompt do not
  match, so the hook never double-rewrites them.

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
stale project state, and never executes it. A handoff file that is tracked by
git is never injected, and the skip is logged once per change; that closes the
committed-file route, so a cloned repository cannot ship its own committed
`.opencode/handoff/CURRENT.md` into your model context. Prompt injection is
still not impossible in general: an untracked handoff dropped into a project
by other means would load automatically. Before running OpenCode in an
unfamiliar repository, read or remove that file, or disable the plugin there
(`"options": { "disabled": true }` in `opencode.json`).

Symlinks are resolved before the containment check, so a handoff that links to
a file outside the project is ignored. Absolute and `..` paths in the `path`
option are rejected.

### Secret scan

Before injecting, the plugin scans the raw handoff text for common secret
shapes, conservatively and with no entropy scanning or external calls. It is a
**best-effort safety net, not a guarantee**: it can miss secret formats it does
not know and can produce false positives on long lookalike strings.

It catches:

- PEM private key blocks: `-----BEGIN [A-Z ]*PRIVATE KEY-----`
- AWS access key IDs: `AKIA` or `ASIA` plus 16 uppercase alphanumerics
- GitHub tokens: `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_` plus 36 alphanumerics,
  or `github_pat_` plus 22+ alphanumerics/underscores
- npm tokens: `npm_` plus 36 alphanumerics
- OpenAI/Anthropic-style keys: `sk-` plus 20+ `[A-Za-z0-9_-]` characters,
  including `sk-ant-...`
- Slack tokens: `xox[baprs]-` followed by 10+ token characters
- Google API keys: `AIza` plus 35 `[0-9A-Za-z_-]` characters
- JWTs: `eyJ` plus three dot-separated base64url segments of 10+ characters

If any pattern matches, the whole handoff is skipped (nothing from it is
injected) and a warning names the pattern kind(s) with only a masked hint
(first 4 characters plus `…`), never the full value. The scan runs on every
changed file, so expect one warning per file change. To resume injection,
write the note elsewhere, remove the token, or put `<!-- handoff:off -->` as
the first non-empty line to pause the plugin for this project.

## Isolation

- The handoff path is resolved inside `ctx.location.project.directory`; an
  absolute path or one escaping the project is rejected.
- A symlink whose real target is outside the project is ignored.
- The plugin holds no global state. If you install it globally it still reads
  only the project you are in.
- The handoff file is local and gitignored; a tracked file is skipped with a
  logged warning. It should never contain secrets, credentials or personal
  data: `/handoff` instructs the agent to keep it clean, and the best-effort
  [secret scan](#secret-scan) skips obvious ones before injection.

## Cost

The block is capped at `maxChars` (default 8000) and is included in every
agent-loop request, because system parts are per-request. A typical 2–3 KB
handoff is roughly 500–800 tokens per model step; providers with prompt
caching can reuse the prefix. Lower `maxChars` if you want a smaller cost.

## Compatibility

Built and tested against OpenCode 2.4.2 and 2.6.7 with `@opencode/plugin` 2.6.7
(V2 plugin API) as a type-only dev dependency; the published package has no
runtime dependencies. Requires Node 20+ (CI runs Node 20 and 22).

CI installs `@opencode/cli@2.4.2` and `@opencode/cli@latest` on Node 20 and 22
and runs the deterministic fake-model suite against both; see
[Tests](#tests) below.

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
| `npm test` | Builds `dist/` with `tsc`, then runs the 39 unit tests (`node --test tests/*.test.mjs`) with a fake plugin context. No OpenCode install or model is needed; tracked-skip, immediate-`git add`, and staleness tests use temporary git repositories (skipped only if `git` is unavailable). CI runs it on Node 20 and 22. |
| `npm run e2e` | `node tests/e2e-fake-model.mjs`: the deterministic suite. Needs `opencode` on `PATH` and a built `dist/`, but no model or API key — a local fake OpenAI-compatible server records every request. CI runs it on Node 20/22 against OpenCode 2.4.2 and latest. |
| `npm run e2e:commands` | `node tests/e2e-commands.mjs`: starts `opencode serve` with a fake model provider and checks command registration and dispatch through the HTTP API (3 checks). |
| `npm run e2e:real` | `node tests/e2e.mjs`: the optional real-model suite (8 scenarios); needs a configured model and makes real model calls. |
| `npm run e2e:all` | Runs the fake-model suite, the commands suite and the real-model suite in that order. |
| `npm run build` | Type-checks and compiles `src/` to `dist/` with strict `tsc`. |
| `npm pack --dry-run` | Prints the files that would be published. |

### Tests

`tests/e2e-fake-model.mjs` (`npm run e2e`) starts
[`tests/fake-model-server.mjs`](tests/fake-model-server.mjs), a dependency-free
OpenAI-compatible `POST /v1/chat/completions` server, and configures each
throwaway project with a custom provider pointing at it. It drives
`opencode run --standalone --auto` with an isolated home directory and asserts
on the **recorded requests**, not on model prose: the handoff is present in
every agent-loop request (initial and after a tool result), child subagent
requests include it, `maxChars` keeps head and tail markers, other projects
record zero handoff mentions, a git-tracked handoff is skipped with a warning,
a moved HEAD adds the `STALE:` note, a fake token skips injection with a masked
warning and never logs the value, the off directive only works as the first
non-empty line (prose mentions still inject), a symlink outside the project
is ignored, headless `/handoff-show` is rewritten into the sentinel-wrapped
handoff, and headless `/handoff <notes>` is rewritten into the write prompt
with the current HEAD (11 scenarios). When the host cannot create a symlink
the scenario is reported as `skipped`, not `ok`.

`tests/e2e.mjs` (`npm run e2e:real`) is the optional manual real-model suite:
empty project (parent + subagent), handoff present (parent + subagent),
survival across a tool call, symlink escape, the off directive, a prose mention
of the marker, `maxChars` head-and-tail truncation, and cross-project isolation
(8 scenarios). `tests/e2e-commands.mjs` starts `opencode serve` and verifies
through the HTTP API that `/handoff` and `/handoff-show` are listed by
`GET /api/command` and that `POST /api/session/:id/command` runs their plugin
`execute` handlers (3 checks), each in its own fresh session. Manual steps,
including an optional TUI check, are in [`tests/e2e.md`](tests/e2e.md).

## License

This plugin is licensed under the MIT License. See [LICENSE](LICENSE).

## Author

- **Author:** Arpan Goyal
- **LinkedIn:** https://www.linkedin.com/in/arpangoyal97/
- **GitHub:** https://github.com/NobleChicken97
- **Email:** arpangoyal2005@Gmail.com
