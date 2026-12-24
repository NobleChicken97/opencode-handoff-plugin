# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Publish workflow: the GitHub Packages job now has `needs: publish`, so the
  mirror only publishes after the primary npmjs publish succeeds and can never
  get ahead of it.
- CI pins OpenCode `2.6.7` in the fake-model e2e matrix alongside `2.4.2` and
  `latest`, so 2.6.7 stays covered when `latest` moves on. Verified locally on
  Linux 2.6.7: fake-model 11/11 scenarios and commands 3/3 pass.

## [0.2.4] - 2026-12-25

### Added

- GitHub Packages mirror: the Publish workflow now also publishes the scoped
  `@noblechicken97/opencode-handoff-plugin` package to
  `https://npm.pkg.github.com` (via `GITHUB_TOKEN` with `packages: write`) on
  every `v*` tag, alongside the unscoped npmjs publish. README documents the
  authenticated install (`read:packages` token required even for public
  packages).

## [0.2.3] - 2026-12-24

### Added

- Headless prompt support: a `session.hook("prompt")` handler recognizes a
  literal headless prompt (trimmed `/handoff`, `/handoff` followed by notes, or
  exactly `/handoff-show`) and rewrites `event.prompt.text` at admission to
  the same prompt the matching slash command sends, preserving `files`,
  `agents` and `skills`. This makes `opencode run "/handoff"`,
  `opencode run "/handoff <notes>"` and `opencode run "/handoff-show"` work
  even though OpenCode does not dispatch plugin commands headless. Built
  prompts, prose mentions and other slash names are untouched, so the command
  path is not double-rewritten.
- Unit tests for headless prompt recognition/rewriting and the immediate
  post-`git add` tracked check (39 tests total); two deterministic fake-model
  e2e scenarios for headless `/handoff-show` and `/handoff <notes>` (11
  scenarios total).

### Changed

- Tracked-handoff check is exact instead of TTL-memoized: removed the 5-second
  cache for both `git ls-files --error-unmatch` and `git rev-parse` HEAD, so a
  newly `git add`ed handoff is skipped and a moved HEAD is noted on the very
  next model request. Documented `/handoff-show` local-output investigation:
  server-plugin context exposes no `session.shell` in OpenCode 2.4.2 or 2.6.7
  (observed: `typeof ctx.session.shell === "undefined"`), although the HTTP
  `POST /api/session/:id/shell` endpoint runs locally with zero model requests;
  `ctx.session.synthetic` creates a synthetic message that starts a model
  request; a TUI plugin (`./tui`) loads in a pty-run real TUI and can show a
  local `ui.dialog.alert`, but a same-name `/handoff-show` slash command is
  shadowed by the server plugin command. Kept the sentinel echo, and README
  now describes the tested options and remaining limitation.

## [0.2.2] - 2026-12-24

### Fixed

- `package.json` now declares `repository`, `homepage` and `bugs`, which npm
  provenance validation requires to match the GitHub repository.

## [0.2.1] - 2026-12-24

### Added

- `.github/workflows/publish.yml`: publishes `v*` tags to npm through Trusted
  Publishing (GitHub OIDC, `--provenance`), verifying the tag matches
  `package.json` and running the unit tests first. No npm token or OTP is
  stored; `CONTRIBUTING.md` documents the one-time trusted-publisher setting.

## [0.2.0] - 2026-12-24

### Added

- Deterministic end-to-end suite `tests/e2e-fake-model.mjs`
  (`npm run e2e`, the CI suite) and dependency-free fake OpenAI-compatible
  model server `tests/fake-model-server.mjs`. It records every
  `/v1/chat/completions` request and proves, without a real model or API key:
  the handoff is in every agent-loop request (initial and after a tool
  result), subagent child requests include it, `maxChars` keeps head and tail
  markers, other projects record zero handoff mentions, a git-tracked handoff
  is skipped with a warning, a moved HEAD adds the `STALE:` note, a fake
  secret token skips injection with a masked warning and never leaks the
  value, the off directive only works as the first non-empty line, and a
  symlink outside the project is ignored (9 scenarios).
- CI runs the deterministic fake-model suite on Node 20 and 22 against
  `@opencode/cli@2.4.2` and `@opencode/cli@latest`.
- Tracked handoff skip: at injection time the plugin runs
  `git ls-files --error-unmatch -- <path>` in the project directory (argument
  array, no shell). If git tracks the file, it is not injected and a warning
  is logged once per change. Non-zero exit (untracked, not a git repository,
  git missing) proceeds as untracked. This closes the cloned-repository route
  for committed handoff files.
- Staleness warning: `/handoff` resolves the current HEAD short hash and asks
  the agent to write `Commit: <short-hash>` in `## State`. Injection parses
  that line and, when HEAD has moved since, appends
  `STALE: written at commit <old>; HEAD is now <new> — re-check before trusting the state above.`
  before the `Source:` line. Missing recorded commit or no git means no note;
  `/handoff-show` is unchanged.
- Secret scan safety net: before injecting, the raw handoff is scanned for
  conservative shapes (PEM private keys, AWS access key IDs, GitHub tokens,
  npm tokens, OpenAI/Anthropic-style keys, Slack tokens, Google API keys,
  JWTs). A match skips injection and logs the kind(s) with a masked hint
  (first 4 characters plus `…`), never the full value. Documented as
  best-effort, not a guarantee.
- Unit tests for the git seam, tracked skip, staleness helpers and hook,
  `/handoff` HEAD prompt, and the secret scan (34 tests total).

### Changed

- Relicensed to the MIT License; the project is an open-source plugin.
- Requires Node 20+ (CI runs Node 20 and 22). `@opencode/plugin` remains a
  type-only dev dependency with zero runtime dependencies.
- `npm run e2e` now runs the deterministic fake-model suite; the optional
  real-model suite moved to `npm run e2e:real`, and `npm run e2e:commands`
  runs the command-dispatch suite (`npm run e2e:all` runs everything).
- `buildHandoffPrompt(extra, path, head = null)` accepts the current HEAD
  short hash; `wrapHandoff(text, path, maxChars, note = null)` accepts an
  optional note placed before the `Source:` line.

### Fixed

- Command-dispatch e2e gives `/handoff` its own fresh session instead of
  reusing the `/handoff-show` session, avoiding model/tool history
  interference; `npm run e2e:commands` now uses the fake model provider so it
  needs no real model.
- Cross-project isolation tests load the plugin in the project without a
  handoff as well, proving it stays empty while the plugin is active; the
  real-model suite also keeps a no-plugin case.
- Symlink e2e scenarios report `skipped (reason)` (with an `N skipped` summary
  and exit code 0 when nothing failed) instead of printing `ok` when the host
  cannot create a symlink.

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

[Unreleased]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.2.4...HEAD
[0.2.4]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.4...v0.2.0
[0.1.4]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/NobleChicken97/opencode-handoff-plugin/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/NobleChicken97/opencode-handoff-plugin/releases/tag/v0.1.0
