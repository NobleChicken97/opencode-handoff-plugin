# Contributing

Bug reports, focused pull requests and documentation fixes are welcome. This
plugin is small and dependency-free; keep changes small and verifiable.

## Development setup

- Node.js 18 or newer (CI runs 20 and 22).
- No runtime dependencies. `@opencode/plugin` is a type-only dev dependency.

```sh
npm install
npm test
```

`npm test` runs `npm run build` (strict `tsc`, `src/` → `dist/`) and then
`node --test tests/*.test.mjs`: 18 unit tests against the built `dist/`, using
a fake plugin context. No OpenCode install or model is needed. `dist/` and
`node_modules/` are gitignored; do not commit them.

## Code style

- TypeScript with `strict`, `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes` (`tsconfig.json`). Keep the build free of new
  errors and avoid `any` and suppression comments.
- Match the existing formatting: 2-space indent, single quotes, no
  semicolons.
- Pure, I/O-free helpers live in `src/handoff.ts` (option parsing, path
  containment, wrapping and truncation, the off marker, prompt builders). Keep
  them exported and unit-testable in `tests/handoff.test.mjs`. Plugin wiring,
  filesystem reads and OpenCode hooks live in `src/index.ts`.
- Keep `@opencode/plugin` a **type-only** dev dependency (`import type`); the
  published package must keep zero runtime dependencies.
- Tests are plain ESM `.mjs` files using `node:test` and
  `node:assert/strict`. No test framework dependency.
- For helper changes add cases to `tests/handoff.test.mjs`; for wiring,
  command registration or injection-policy changes, run the e2e suites too.

## End-to-end tests

The e2e suites drive a real `opencode` binary (2.4.2 at the time of writing)
against the built `dist/` in throwaway projects under the OS temp directory.
They need:

- `opencode` on `PATH` with a model configured;
- a built `dist/` (`npm run build`, also done by `npm test`).

```sh
npm run e2e   # node tests/e2e.mjs && node tests/e2e-commands.mjs
```

| Script | What it checks |
| --- | --- |
| [`tests/e2e.mjs`](tests/e2e.mjs) | 8 scenarios through `opencode run`: empty project (parent + subagent), handoff present (parent + subagent), survival across a tool call, symlink escape, the off directive, a prose mention of the marker, `maxChars` head-and-tail truncation, cross-project isolation. |
| [`tests/e2e-commands.mjs`](tests/e2e-commands.mjs) | Starts `opencode serve`: `GET /api/command` lists `/handoff` and `/handoff-show`, and `POST /api/session/:id/command` runs each plugin `execute` handler. 3 checks. |

The e2e suites are not part of CI: GitHub Actions has no OpenCode install or
model. Run them locally when a change touches plugin wiring, command
registration, hooks or the injection policy. [`tests/e2e.md`](tests/e2e.md)
also has a short manual TUI checklist.

### Windows / WSL note

When the repository lives on a WSL filesystem and Windows `opencode` is on
`PATH`, `npm run e2e` fails because `cmd.exe` (which npm uses for scripts on
Windows) cannot start in a `\\wsl.localhost\...` UNC working directory. Map
the WSL share to a drive and run the scripts from there:

```powershell
New-PSDrive -Name TS -PSProvider FileSystem -Root "\\wsl.localhost\Ubuntu" -Scope Global
Set-Location "TS:\root\projects\opencode-handoff-plugin"
node tests/e2e.mjs
node tests/e2e-commands.mjs
```

Adjust the path to your checkout and use Windows Node so it finds the Windows
`opencode` on `PATH`.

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
- `npm test` must pass; run the e2e suites when plugin wiring, commands,
  hooks or option handling change.
- Update `README.md` and `CHANGELOG.md` (`Unreleased`) when behaviour,
  options, commands or compatibility change.

## Releasing (maintainers)

1. Confirm `main` is green: CI runs `npm test` and `npm pack --dry-run` on
   Node 20 and 22.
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
7. Publish to npm: `npm publish` (`prepublishOnly` builds `dist/`; the tarball
   contains `dist/`, `README.md`, `LICENSE` and `package.json`).
8. Create the GitHub Release from the tag, using the changelog section as the
   release notes.

## Security disclosures

Do not open a public issue for a prompt-injection or symlink-escape finding,
or anything that could let a handoff leave its project boundary or execute
code. Email the author, Arpan Goyal, at
[arpangoyal2005@Gmail.com](mailto:arpangoyal2005@Gmail.com) with the details
and a minimal reproduction; allow time for a fix before disclosing. Ordinary
bugs and documentation issues are welcome as GitHub issues.
