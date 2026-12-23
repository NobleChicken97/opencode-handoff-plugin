# opencode-handoff-plugin

Per-project handoff for [OpenCode](https://opencode.ai): a local handoff file
that is injected into the model context automatically, isolated per project.

Every project keeps its own state in `.opencode/handoff/CURRENT.md`. When a
session starts, the plugin adds that file to the system context once — and
again if the file changes or after a compaction replaces the history. Another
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
- `/handoff-show` — print the current handoff.

## How it works

- On load, the plugin resolves the project directory from `ctx.location` and
  reads the handoff file inside it (default `.opencode/handoff/CURRENT.md`).
- On each `context` hook call it decides whether to inject: once per session,
  again when the file's fingerprint changes, and again after a compaction,
  detected because the message the block was anchored to no longer exists in
  the history.
- The block is labelled as recorded project state that may be stale — not as
  instructions from the user.
- The file is re-read only when its mtime or size changes, so the steady-state
  cost is one `stat` per model request.
- If the file is missing, empty, or contains `<!-- handoff:off -->`, nothing is
  injected.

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

## Isolation

- The handoff path is resolved inside `ctx.location.project.directory`; an
  absolute path or one escaping the project is rejected.
- The plugin holds no global state. If you install it globally it still reads
  only the project you are in.
- The handoff file is local and gitignored; it should never contain secrets,
  credentials or personal data. `/handoff` instructs the agent to keep it clean.

## Cost

The block is capped at `maxChars` (default 8000). A typical 2–3 KB handoff is
roughly 500–800 tokens, once per session, not per message.

## Compatibility

Built and tested against OpenCode 2.4.2 with `@opencode/plugin` 2.6.7 (V2
plugin API). Requires Node 18+.

## Development

```sh
npm install
npm test
```

`npm test` builds with `tsc` and runs the unit tests with `node --test`. An
optional end-to-end check with a real OpenCode binary lives in
[`tests/e2e.md`](tests/e2e.md).

## License

This project is licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE), a permissive MIT-style license that excludes Anthropic, PBC, its affiliates, personnel/agents acting on its behalf, and Anthropic-operated models and automated systems from all rights. It is source-available, not OSI-approved open source. Based on MITNC-1.0 by The Shop.

## Author

- **Author:** Arpan Goyal
- **LinkedIn:** https://www.linkedin.com/in/arpangoyal97/
- **GitHub:** https://github.com/NobleChicken97
- **Email:** arpangoyal2005@Gmail.com
