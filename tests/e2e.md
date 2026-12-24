# End-to-end verification

The unit tests (`npm test`) cover the injection policy with a fake plugin
context. The e2e suites exercise a real OpenCode install against the built
package in throwaway projects under the OS temp directory, so your working
project is not touched.

## Automated suites

Prerequisites: `opencode` on `PATH` and a built `dist/` (`npm run build`).

```sh
npm run e2e            # node tests/e2e-fake-model.mjs (deterministic, default)
npm run e2e:commands   # node tests/e2e-commands.mjs (opencode serve API)
npm run e2e:real       # node tests/e2e.mjs (real model, optional)
npm run e2e:all        # all three
```

| Script | Needs | What it checks | Expected output |
| --- | --- | --- | --- |
| [`tests/e2e-fake-model.mjs`](e2e-fake-model.mjs) | `opencode`, no model/API key | Starts [`fake-model-server.mjs`](fake-model-server.mjs), an OpenAI-compatible `POST /v1/chat/completions` stub, and configures a custom provider pointing at it in throwaway projects with an isolated home directory. Asserts on **recorded requests**: handoff in every agent-loop request (initial + after a tool result), subagent child requests, `maxChars` head/tail markers, isolation (other projects record zero handoff mentions), git-tracked skip warning, headless `/handoff-show` and `/handoff <notes>` prompt-hook rewrites, `STALE:` note after HEAD moves, secret-scan skip with masked warning and no leaked token, off directive only as first line (prose mention still injects), symlink outside ignored. | 11 scenarios `ok`, then `fake-model end-to-end: OK` (a host that cannot create a symlink reports that scenario `skipped` and `N skipped`) |
| [`tests/e2e-commands.mjs`](e2e-commands.mjs) | `opencode`, no model/API key | Starts `opencode serve` with the fake provider: `GET /api/command` lists `/handoff` and `/handoff-show`, and `POST /api/session/:id/command` runs each plugin `execute` handler (observed as the prompt admitted by `ctx.session.prompt`), each in its own fresh session. | 3 scenarios `ok`, then `commands end-to-end: OK` |
| [`tests/e2e.mjs`](e2e.mjs) | `opencode` with a real model configured | Optional manual/staging suite through `opencode run`: empty project (parent + subagent), handoff present (parent + subagent), survival across a tool call, symlink escape, the off directive, a prose mention of the marker, `maxChars` head-and-tail truncation, cross-project isolation. | 8 scenarios `ok`, then `end-to-end: OK` |

CI runs `npm run e2e` (the deterministic fake-model suite) on Node 20/22 with
OpenCode 2.4.2 and latest; the commands and real-model suites are optional
manual checks. On Windows with the repository on a WSL filesystem, run the
scripts from a single-letter mapped drive (see the Windows/WSL note in
[CONTRIBUTING.md](../CONTRIBUTING.md#windows--wsl-note)).

When a symlink cannot be created (Windows without symlink privileges and no
WSL fallback), symlink scenarios print `skipped (reason)` rather than `ok`;
the summary includes `N skipped`, and the exit code stays 0 if nothing failed.

## Optional manual TUI check

The automated suites cover `opencode run` and the server `session.command`
path. To see the TUI path by hand, use a scratch project configured with this
plugin (its local path or the installed package in `opencode.json`):

1. First session, no handoff file yet. Run
   `opencode run --standalone --auto "Quote the first line of the PROJECT HANDOFF block. If there is none, reply NONE."`
   Expected: `NONE`.
2. In the TUI, run `/handoff` (optionally with notes). The agent writes
   `.opencode/handoff/CURRENT.md`; in a git repository it first runs
   `git check-ignore -q <path>` and adds the handoff directory to `.gitignore`
   if it is not ignored. Check with `cat .opencode/handoff/CURRENT.md`: expect
   the `State` / `Next steps` / `Open questions` / `Last verified` / `Do not`
   sections.
3. Still in the TUI, run `/handoff-show`. Expected: the model echoes the file
   between `<<<OPENCODE-HANDOFF-BEGIN>>>` and `<<<OPENCODE-HANDOFF-END>>>`; the
   echo is not guaranteed byte-for-byte (see the [README](../README.md#commands)).
   Headless `opencode run "/handoff-show"` and `opencode run "/handoff NOTES"`
   are rewritten by the plugin's prompt hook into the same prompts the commands
   send.
4. New session in the same project: run
   `opencode run --standalone --auto "Quote the first line of the PROJECT HANDOFF block."`
   Expected: `# Handoff`.
5. Isolation: run step 4's prompt in a different project (without the plugin
   or without a handoff). Expected: `NONE`.
6. Subagent: in the project, ask the parent session to spawn a subagent that
   quotes the first line of the PROJECT HANDOFF block. Expected: the subagent
   also sees it (each session gets its own injection).
