# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.4] - 2026-12-24

### Added

- `tests/e2e.mjs` (`npm run e2e`): an automated end-to-end suite that drives a
  real OpenCode binary against the built package in throwaway projects: empty
  project (parent + subagent), handoff present (parent + subagent), survival
  across a tool call, symlink escape, the off directive, a prose mention of the
  marker, `maxChars` head-and-tail truncation, and cross-project isolation.
- `tests/e2e-commands.mjs` (`npm run e2e`): starts `opencode serve` against the
  built package and verifies through the server API that `/handoff` and
  `/handoff-show` are registered (`GET /api/command`) and that
  `POST /api/session/:id/command` runs their plugin `execute` handlers.
- `CONTRIBUTING.md` (development, e2e, commit, release and security-disclosure
  guidance) and `assets/demo.png`, a terminal card rendered from real
  `node tests/e2e.mjs` and `node tests/e2e-commands.mjs` output.

### Changed

- `/handoff-show` asks the model to echo the handoff between fixed sentinel
  lines (`<<<OPENCODE-HANDOFF-BEGIN>>>` / `<<<OPENCODE-HANDOFF-END>>>`), since
  plugin command `execute` returns `Promise<void>` and no server-plugin API in
  OpenCode 2.4.2 renders local user-visible output without a model call.
- README documents that plugin commands dispatch through `session.command`
  (TUI and server API), and that headless `opencode run "/handoff-show"` does
  not dispatch slash commands.
- README rewritten for publication: badges, at-a-glance summary, quick start,
  a handoff example, command and test tables, and the demo image.
  `tests/e2e.md` now points at the automated suites plus an optional manual
  TUI check.

## [0.1.3] - 2026-12-24

### Changed

- README `Security` section: a cloned repository can ship its own committed
  handoff that loads automatically; the "not instructions" label reduces but
  does not prevent prompt injection. It documents reading/removing the file or
  disabling the plugin for untrusted repositories.
- `/handoff` now checks the ignore rule first: in a git repository it runs
  `git check-ignore -q <path>` and adds the handoff directory to `.gitignore`
  before writing when it is not ignored.
- Documented that `/handoff-show` is a model call, so its output is not
  guaranteed byte-for-byte.

## [0.1.2] - 2026-12-24

### Fixed

- Symlink isolation: the handoff's real path is resolved and must stay inside
  the project, so a symlink to a file outside the project is ignored instead of
  injected.
- The `/handoff` prompt now describes injection on every agent-loop request
  (it still said once per session).
- The off directive is only honoured as the first non-empty line, so mentioning
  `<!-- handoff:off -->` in prose no longer disables the handoff.
- Truncation omits the middle and keeps both ends, so trailing "Do not"
  warnings survive.
- GitHub installs work: `prepare` builds `dist/` on install from a git URL.

### Changed

- `@opencode/plugin` is now a type-only dev dependency; the published package
  has no runtime dependencies (removes the 16 transitive audit findings).
- Removed the unused fingerprint/hash bookkeeping.

## [0.1.1] - 2026-12-24

### Fixed

- The handoff is now added to the system context on every agent-loop model
  request instead of only the first one. The system part is per-request and
  not persisted in conversation history, so the previous once-per-session
  logic lost the handoff after the first tool call or compaction.

## [0.1.0] - 2026-12-24

### Added

- First release. A project-local handoff file (`.opencode/handoff/CURRENT.md`)
  added to the system context on every agent-loop model request, so it stays
  present across tool continuations and after compaction.
- Registers `/handoff` and `/handoff-show` commands.
- Options: `path`, `maxChars`, `disabled`. Paths outside the project are
  rejected; `<!-- handoff:off -->` disables injection.
- Unit tests with `node --test`; end-to-end verification steps in `tests/e2e.md`.

[Unreleased]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.4...HEAD
[0.1.4]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/NobleChicken97/opencode-handoff-plugin/releases/tag/v0.1.0
