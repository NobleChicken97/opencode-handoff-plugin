# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/NobleChicken97/opencode-handoff-plugin/releases/tag/v0.1.0
