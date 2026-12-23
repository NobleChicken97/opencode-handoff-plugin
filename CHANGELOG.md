# Changelog

## [0.1.0] - 2026-12-24

- First release. A project-local handoff file (`.opencode/handoff/CURRENT.md`)
  injected into the model context once per session, again when the file
  changes, and again after a compaction replaces the anchored history.
- Registers `/handoff` and `/handoff-show` commands.
- Options: `path`, `maxChars`, `disabled`. Paths outside the project are
  rejected; `<!-- handoff:off -->` disables injection.
- Unit tests with `node --test`; end-to-end verification steps in `tests/e2e.md`.
