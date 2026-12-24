# Contributing

Bug reports, focused pull requests and documentation fixes are welcome. This
plugin is small and dependency-free; keep changes small and verifiable.

## Development setup

- Node.js 20 or newer (CI runs 20 and 22).
- No runtime dependencies. `@opencode/plugin` is a type-only dev dependency.

```sh
npm install
npm test
```

`npm test` runs `npm run build` (strict `tsc`, `src/` → `dist/`) and then
`node --test tests/*.test.mjs`: 34 unit tests against the built `dist/`, using
a fake plugin context. No OpenCode install or model is needed. `dist/` and
`node_modules/` are gitignored; do not commit them.

## Code style

- TypeScript with `strict`, `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes` (`tsconfig.json`). Keep the build free of new
  errors and avoid `any` and suppression comments.
- Match the existing formatting: 2-space indent, single quotes, no
  semicolons.
- Pure, I/O-free helpers live in `src/handoff.ts` (option parsing, path
  containment, wrapping and truncation, the off marker, secret scanning, git
  seams, staleness notes, prompt builders). Keep them exported and
  unit-testable in `tests/handoff.test.mjs`. Plugin wiring, filesystem reads
  and OpenCode hooks live in `src/index.ts`.
- Keep `@opencode/plugin` a **type-only** dev dependency (`import type`); the
  published package must keep zero runtime dependencies.
- Tests are plain ESM `.mjs` files using `node:test` and
  `node:assert/strict`. No test framework dependency.
- For helper changes add cases to `tests/handoff.test.mjs`; for wiring,
  command registration or injection-policy changes, run the deterministic
  fake-model e2e suite too.

## End-to-end tests

```sh
npm run e2e            # node tests/e2e-fake-model.mjs (deterministic, default)
npm run e2e:commands   # node tests/e2e-commands.mjs (opencode serve API)
npm run e2e:real       # node tests/e2e.mjs (real model, optional)
npm run e2e:all        # all three, in that order
```

### Deterministic fake-model suite (`npm run e2e`)

[`tests/e2e-fake-model.mjs`](tests/e2e-fake-model.mjs) needs `opencode` on
`PATH` (tested with 2.4.2) and a built `dist/` (`npm run build`, also done by
`npm test`), but **no model, API key or network**. It starts
[`tests/fake-model-server.mjs`](tests/fake-model-server.mjs), a dependency-free
OpenAI-compatible `POST /v1/chat/completions` server, and configures each
throwaway project with a custom provider pointing at it:

```jsonc
{
  "providers": {
    "fake": {
      "name": "Fake OpenAI-compatible provider",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:<port>/v1", "apiKey": "test-key" },
      "models": { "fake-model": { "name": "Fake model", "capabilities": { "tools": true } } }
    }
  },
  "model": "fake/fake-model",
  "plugins": ["<absolute path to this repository>"]
}
```

OpenCode runs with an isolated home/config directory, so your own global
plugins, providers, MCP servers and credentials do not affect the results.
The server records every request body and scripts a deterministic reply from
markers in the last user message (plain text by default, `read tasks.js` for
`TOOLTEST`, a `subagent` call for `SUBAGENTTEST`). The suite asserts on the
recorded system context, not on model prose: 11 scenarios covering the handoff
in every agent-loop request (initial and after a tool result), the handoff in
subagent child sessions, `maxChars` head-and-tail truncation, cross-project
isolation (with and without the plugin), the git-tracked skip warning, the
headless `/handoff-show` and `/handoff <notes>` prompt-hook rewrites, the
`STALE:` note after HEAD moves, the secret scan warning without leaking the
token, the off directive vs a prose mention, and the symlink-escape skip.

When the host cannot create a symlink (Windows without symlink privileges and
no WSL fallback), that scenario prints `skipped (reason)` instead of `ok` and
the summary reports `N skipped`; the exit code stays 0 if nothing failed.

### Command-dispatch suite (`npm run e2e:commands`)

[`tests/e2e-commands.mjs`](tests/e2e-commands.mjs) starts a real
`opencode serve` with the same fake provider and an isolated home, then
verifies through the HTTP API that `GET /api/command` lists `/handoff` and
`/handoff-show` and that `POST /api/session/:id/command` runs each plugin
`execute` handler. Each command gets its own fresh session so a prior command
or model/tool history cannot interfere (3 checks).

### Real-model suite (`npm run e2e:real`)

[`tests/e2e.mjs`](tests/e2e.mjs) is the optional manual/staging suite. It
needs an `opencode` install with a model configured and makes real model
calls. It checks 8 scenarios through `opencode run`: empty project (parent +
subagent), handoff present (parent + subagent), survival across a tool call,
symlink escape, the off directive, a prose mention of the marker, `maxChars`
head-and-tail truncation, and cross-project isolation. The symlink scenario
uses the same explicit-skip reporting as the deterministic suite.

### CI

GitHub Actions runs:

- `npm test` and `npm pack --dry-run` on Node 20 and 22;
- `npm run e2e` (the deterministic fake-model suite) on Node 20 and 22 with
  `@opencode/cli@2.4.2` and `@opencode/cli@latest`, installed with
  `npm install --global @opencode/cli@<version>` on `ubuntu-latest`;
- the real-model suite is not run in CI (there is no configured model).

[`tests/e2e.md`](tests/e2e.md) also has a short manual TUI checklist.

### Windows / WSL note

When the repository lives on a WSL filesystem and Windows `opencode` is on
`PATH`, `npm run e2e` fails because `cmd.exe` (which npm uses for scripts on
Windows) cannot start in a `\\wsl.localhost\...` UNC working directory. Map the
WSL share to a **single-letter** drive visible to Windows processes and run
the scripts from there:

```powershell
net use X: "\\wsl.localhost\Ubuntu"
Set-Location X:\root\projects\opencode-handoff-plugin
node tests/e2e-fake-model.mjs
```

Adjust the path to your checkout and use Windows Node so it finds the Windows
`opencode` on `PATH`. Use a single-letter drive: a multi-letter PowerShell
drive such as `TS:` makes the plugin path `TS:/...`, which OpenCode parses as
a `ts:` package URL instead of a local directory (and `New-PSDrive` does not
create a drive letter visible to child Windows processes unless run in the
same process). The fake-model suite spawns OpenCode asynchronously so its
in-process fake server can answer model requests.

## Commits, versioning and changelog

This project follows
[Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/),
[Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html) and
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).

- Commit subjects: `<type>[(scope)][!]: <summary>`, for example
  `fix: reject symlinks that resolve outside the project` or
  `docs: document command dispatch limits`. Common types: `feat`, `fix`,
  `docs`, `test`, `refactor`, `chore`, `ci`.
- Mark breaking changes with `!` before the colon and a `BREAKING CHANGE:`
  footer.
- While the public API is `0.x`, `feat:` bumps the minor version and `fix:`
  bumps the patch; `1.0.0` is the commitment to a stable public API.
- Add user-visible changes under `## [Unreleased]` in `CHANGELOG.md`, using
  the `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed` or `Security`
  groups.

## Pull requests

- One logical change per pull request, with a Conventional Commit title.
- `npm test` must pass; run `npm run e2e` (the deterministic fake-model suite)
  and `npm run e2e:commands` when plugin wiring, commands, hooks or option
  handling change. Run `npm run e2e:real` only when you have a configured model.
- Update `README.md` and `CHANGELOG.md` (`Unreleased`) when behaviour,
  options, commands or compatibility change.

## Releasing (maintainers)

1. Confirm `main` is green: CI runs `npm test` and `npm pack --dry-run` on
   Node 20 and 22, and the fake-model e2e suite against OpenCode 2.4.2 and
   latest on Node 20 and 22.
2. Bump the version in `package.json` (SemVer; while `0.x`, minor for
   features and patch for fixes) and keep the `version` fields in
   `package-lock.json` in sync — `npm version X.Y.Z --no-git-tag-version`
   updates both without committing or tagging.
3. Move the `[Unreleased]` entries in `CHANGELOG.md` under
   `## [X.Y.Z] - YYYY-MM-DD`, add the compare link for the new tag, update the
   `[Unreleased]` compare link, and reset `## [Unreleased]` to empty.
4. Commit `chore(release): vX.Y.Z`.
5. Create an annotated tag on that commit (`-s` to sign if a signing key is
   configured) and push the commit and the tag explicitly:
   `git tag -s vX.Y.Z -m "Release vX.Y.Z"` (or `git tag -a ...`),
   `git push origin main`, `git push origin vX.Y.Z`. Never move or delete a
   published tag; fix forward with a new PATCH version.
6. Check that the tag, manifest and changelog agree:
   `git ls-remote --tags origin` and `npm pkg get version`.
7. Publishing is automatic: pushing a `vX.Y.Z` tag runs the Publish workflow
   (`.github/workflows/publish.yml`), which verifies the tag matches
   `package.json`, runs the tests and publishes with npm Trusted Publishing
   (`id-token: write`, `--provenance`) — no npm token or OTP is stored in the
   repository. npm must have this repository's trusted publisher configured
   (package settings → Publishing access → Trusted Publishing: GitHub Actions,
   repository `NobleChicken97/opencode-handoff-plugin`, workflow `publish.yml`).
   Manual fallback only if trusted publishing is unavailable: `npm publish`
   from a clean checkout (`prepublishOnly` builds `dist/`). The same tag also
   publishes a scoped mirror (`@noblechicken97/opencode-handoff-plugin`) to
   GitHub Packages with `GITHUB_TOKEN` (`packages: write`).
8. Create the GitHub Release from the tag, using the changelog section as the
   release notes.

## Security disclosures

Do not open a public issue for a prompt-injection or symlink-escape finding,
or anything that could let a handoff leave its project boundary or execute
code. Email the author, Arpan Goyal, at
[arpangoyal2005@Gmail.com](mailto:arpangoyal2005@Gmail.com) with the details
and a minimal reproduction; allow time for a fix before disclosing. Ordinary
bugs and documentation issues are welcome as GitHub issues.
