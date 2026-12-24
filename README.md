# opencode-handoff-plugin

Per-project handoff for [OpenCode](https://opencode.ai): a local handoff file
that is injected into the model context automatically, isolated per project.

Every project keeps its own state in `.opencode/handoff/CURRENT.md`. On every
model request of an agent loop the plugin adds that file to the system context
— the system part is per-request, not persisted history, so this keeps the
handoff present across tool continuations and after compaction. Another
project's agent cannot see it: the plugin reads only inside the project it was
loaded for, and nothing is installed globally unless you install it globally.

## Install

From npm:

```sh
opencode plugin add opencode-handoff-plugin
```

Or from GitHub:

```sh
opencode plugin add github:NobleChicken97/opencode-handoff-plugin
```

Or add it to `opencode.json(c)`:

```jsonc
{
  "plugins": ["opencode-handoff-plugin"]
}
```

The package registers two commands by itself:

- `/handoff [notes]` — write or update this project's handoff from the current session.
- `/handoff-show` — ask the model to print the current handoff. It is a model
  call, so the output is not guaranteed byte-for-byte; read the file directly
  when exact text matters.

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

All options are optional and passed through the object form in `opencode.json(c)`:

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
| `path` | `.opencode/handoff/CURRENT.md` | Project-relative file to read. Paths outside the project are rejected. |
| `maxChars` | `8000` | Cap on injected characters; longer files are truncated with a pointer. |
| `disabled` | `false` | Register nothing. |

Add the handoff directory to the project's `.gitignore` so it stays local:

```gitignore
.opencode/handoff/
```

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

`npm test` builds with `tsc` and runs the unit tests with `node --test`.

`npm run e2e` drives a real `opencode` binary (must be on PATH) against the
built package in throwaway projects. It is not part of CI because it needs an
OpenCode install and a model; it covers empty projects, parent + subagent,
tool-call continuation, symlink escape, the off directive, prose mentions of
the marker, `maxChars` head+tail truncation, and cross-project isolation. Manual
steps remain in [`tests/e2e.md`](tests/e2e.md).

## License

This project is licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE), a permissive MIT-style license that excludes Anthropic, PBC, its affiliates, personnel/agents acting on its behalf, and Anthropic-operated models and automated systems from all rights. It is source-available, not OSI-approved open source. Based on MITNC-1.0 by The Shop.

## Author

- **Author:** Arpan Goyal
- **LinkedIn:** https://www.linkedin.com/in/arpangoyal97/
- **GitHub:** https://github.com/NobleChicken97
- **Email:** arpangoyal2005@Gmail.com
