# End-to-end verification

The unit tests (`npm test`) cover the injection policy with a fake plugin
context. The e2e suites exercise a real OpenCode install against the built
package in throwaway projects under the OS temp directory, so your working
project is not touched.

## Automated suites

Prerequisites: `opencode` on `PATH` with a model configured, and a built
`dist/` (`npm run build`).

```sh
npm run e2e          # node tests/e2e.mjs && node tests/e2e-commands.mjs
```

| Script | What it checks | Expected output |
| --- | --- | --- |
| [`tests/e2e.mjs`](e2e.mjs) | `opencode run` in fresh projects: empty project (parent + subagent), handoff present (parent + subagent), survival across a tool call, symlink escape, the off directive, a prose mention of the marker, `maxChars` head-and-tail truncation, cross-project isolation. | 8 scenarios `ok`, then `end-to-end: OK` |
| [`tests/e2e-commands.mjs`](e2e-commands.mjs) | Starts `opencode serve`: `GET /api/command` lists `/handoff` and `/handoff-show`, and `POST /api/session/:id/command` runs each plugin `execute` handler (observed as the prompt admitted by `ctx.session.prompt`). | 3 scenarios `ok`, then `commands end-to-end: OK` |

Neither suite runs in CI because it needs an OpenCode install and a model. On
Windows with the repository on a WSL filesystem, run the scripts from a
mapped drive; see the Windows/WSL note in
[CONTRIBUTING.md](../CONTRIBUTING.md#end-to-end-tests).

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
   Headless `opencode run "/handoff-show"` does not dispatch the command (the
   text is sent as an ordinary prompt); use the TUI or the server API.
4. New session in the same project: run
   `opencode run --standalone --auto "Quote the first line of the PROJECT HANDOFF block."`
   Expected: `# Handoff`.
5. Isolation: run step 4's prompt in a different project (without the plugin
   or without a handoff). Expected: `NONE`.
6. Subagent: in the project, ask the parent session to spawn a subagent that
   quotes the first line of the PROJECT HANDOFF block. Expected: the subagent
   also sees it (each session gets its own injection).
