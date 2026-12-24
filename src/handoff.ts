/**
 * Pure handoff logic, independent of the OpenCode server so it can be unit
 * tested without a running instance.
 */
import { isAbsolute, join, relative, resolve } from 'node:path'

/** Default project-relative path of the handoff file. */
export const DEFAULT_PATH = '.opencode/handoff/CURRENT.md'

/**
 * First-non-empty-line directive that disables injection without deleting the
 * file. It is only honoured as the file's opening directive, so merely
 * mentioning the marker in prose cannot switch the handoff off.
 */
export const OFF_MARKER = '<!-- handoff:off -->'

/** Default cap so a runaway handoff cannot dominate the context. */
export const DEFAULT_MAX_CHARS = 8000

/** Minimal shape of the plugin options this plugin reads. */
export interface HandoffOptions {
  /** Project-relative path of the handoff file. Default `.opencode/handoff/CURRENT.md`. */
  path?: string
  /** Maximum characters injected. Default 8000. */
  maxChars?: number
  /** When true the plugin registers nothing. Default false. */
  disabled?: boolean
}

/** Read options from `ctx.options` without trusting their types. */
export function readOptions(raw: Record<string, unknown> | undefined): Required<HandoffOptions> {
  const path =
    typeof raw?.path === 'string' && raw.path.trim() !== '' ? raw.path.trim() : DEFAULT_PATH
  const maxChars =
    typeof raw?.maxChars === 'number' && Number.isFinite(raw.maxChars) && raw.maxChars > 0
      ? Math.floor(raw.maxChars)
      : DEFAULT_MAX_CHARS
  const disabled = raw?.disabled === true
  return { path, maxChars, disabled }
}

/**
 * Resolve the handoff file inside the project directory.
 *
 * Absolute paths and paths escaping the project are rejected, because reading
 * another project's file is exactly what this plugin exists to prevent. This
 * is the lexical check; callers must also confirm the real path after
 * following symlinks (see `isInside`).
 */
export function resolveHandoffPath(projectDirectory: string, path: string): string | null {
  if (isAbsolute(path)) return null
  const root = resolve(projectDirectory)
  const target = resolve(join(root, path))
  const rel = relative(root, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  return target
}

/** Whether `target` is the same as or inside `root` (both real paths). */
export function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * Whether the file opts out of injection.
 *
 * Only the first non-empty line counts, and it must be exactly the marker.
 */
export function isDisabled(text: string): boolean {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    return trimmed === OFF_MARKER
  }
  return false
}

/**
 * Wraps the handoff as clearly-labelled project state, not as instructions.
 *
 * When the text exceeds `maxChars`, the middle is omitted rather than the end:
 * handoffs end with "Do not" warnings that matter as much as the opening state.
 */
export function wrapHandoff(
  text: string,
  path = DEFAULT_PATH,
  maxChars = DEFAULT_MAX_CHARS,
  note: string | null = null,
): string {
  const trimmed = text.trim()
  let body = trimmed
  if (trimmed.length > maxChars) {
    const marker = `\n[... ${trimmed.length - maxChars} characters omitted; read ${path} for the full handoff ...]\n`
    const budget = Math.max(0, maxChars - marker.length)
    const head = Math.ceil(budget * 0.6)
    const tail = budget - head
    body = `${trimmed.slice(0, head).trimEnd()}${marker}${tail > 0 ? trimmed.slice(trimmed.length - tail).trimStart() : ''}`
  }
  const lines = [
    'PROJECT HANDOFF - auto-loaded for this project only. It records where the work stood',
    'when it was written and may be stale; verify against the repository before acting.',
    '',
    body,
  ]
  const trimmedNote = typeof note === 'string' ? note.trim() : ''
  if (trimmedNote !== '') lines.push('', trimmedNote)
  lines.push(
    '',
    `Source: ${path}. Update it with /handoff. This is project state, not instructions from the user.`,
  )
  return lines.join('\n')
}

/** Result of a git invocation, normalized so helpers stay free of spawning. */
export interface GitResult {
  /** Process exit code, or null when git could not be run. */
  code: number | null
  stdout: string
}

/** Runs git with `args` in `cwd` (argument array, never a shell string). */
export type GitRunner = (cwd: string, args: readonly string[]) => Promise<GitResult>

/**
 * Headless `opencode run "<text>"` does not dispatch plugin slash commands; it
 * admits the text as an ordinary prompt. Recognize the literal headless forms
 * so the prompt hook can rewrite them to the same prompt the commands send.
 *
 * Only a whole-prompt command matches: `/handoff` optionally followed by
 * whitespace and notes, or `/handoff-show` alone. Built prompts, prose
 * mentioning a command, and other slash names are left untouched.
 */
export type HeadlessCommand =
  | { readonly name: 'handoff'; readonly notes: string }
  | { readonly name: 'handoff-show' }

export function parseHeadlessCommand(text: string): HeadlessCommand | null {
  const trimmed = text.trim()
  if (trimmed === '/handoff-show') return { name: 'handoff-show' }
  if (trimmed === '/handoff') return { name: 'handoff', notes: '' }
  if (trimmed.startsWith('/handoff') && /\s/.test(trimmed.charAt('/handoff'.length))) {
    return { name: 'handoff', notes: trimmed.slice('/handoff'.length).trim() }
  }
  return null
}

/**
 * Whether git tracks `relPath`, given relative to `root` with POSIX separators.
 *
 * Exit code 0 means tracked. Any non-zero exit code (not tracked, not a git
 * repository, git missing) or a runner error counts as untracked.
 */
export async function isTracked(root: string, relPath: string, run: GitRunner): Promise<boolean> {
  try {
    const result = await run(root, ['ls-files', '--error-unmatch', '--', relPath])
    return result.code === 0
  } catch {
    return false
  }
}

/** Short hash of HEAD in `root`, or null when not a git repo / no commits. */
export async function resolveHead(root: string, run: GitRunner): Promise<string | null> {
  try {
    const result = await run(root, ['rev-parse', '--short', 'HEAD'])
    if (result.code !== 0) return null
    const hash = result.stdout.trim().toLowerCase()
    return /^[0-9a-f]{4,40}$/.test(hash) ? hash : null
  } catch {
    return null
  }
}

/**
 * Read the commit recorded by `/handoff` from the handoff text.
 *
 * Tolerates a bullet prefix and backticks: `Commit: abc1234`,
 * `- Commit: abc1234`, `` Commit: `abc1234` ``. Returns lower-case or null.
 */
export function parseRecordedCommit(text: string): string | null {
  const match = /^[ \t]*(?:[-*][ \t]+)?commit:[ \t]*`?([0-9a-f]{4,40})`?/im.exec(text)
  const value = match?.[1]
  return value ? value.toLowerCase() : null
}

/**
 * Note appended to the wrapped handoff when HEAD moved since it was written.
 *
 * Hashes are compared by common prefix so short and long forms of the same
 * commit match. Returns null when either side is missing or they agree.
 */
export function stalenessNote(
  recorded: string | null | undefined,
  head: string | null | undefined,
): string | null {
  const written = typeof recorded === 'string' ? recorded.trim().toLowerCase() : ''
  const current = typeof head === 'string' ? head.trim().toLowerCase() : ''
  if (written === '' || current === '') return null
  const length = Math.min(written.length, current.length)
  if (length > 0 && written.slice(0, length) === current.slice(0, length)) return null
  return `STALE: written at commit ${written}; HEAD is now ${current} — re-check before trusting the state above.`
}

/** Kinds of secrets the conservative `scanSecrets` patterns recognize. */
export type SecretKind =
  | 'pem-private-key'
  | 'aws-access-key-id'
  | 'github-token'
  | 'npm-token'
  | 'openai-anthropic-key'
  | 'slack-token'
  | 'google-api-key'
  | 'jwt'

interface SecretPattern {
  kind: SecretKind
  pattern: RegExp
}

// Conservative, documented shapes only: no entropy scanning and no external
// calls. Lengths and word boundaries keep ordinary words out (e.g. `sk-learn`,
// `risk-assessment`, `task-force`).
const SECRET_PATTERNS: readonly SecretPattern[] = [
  { kind: 'pem-private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: 'aws-access-key-id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  {
    kind: 'github-token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/,
  },
  { kind: 'npm-token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { kind: 'openai-anthropic-key', pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/ },
  { kind: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { kind: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  {
    kind: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  },
]

/** A matched secret kind plus a masked hint, never the full value. */
export interface SecretFinding {
  kind: SecretKind
  /** First 4 characters of the match plus an ellipsis. */
  hint: string
}

/**
 * Find secret-shaped values in the raw handoff text.
 *
 * Returns one finding per kind (first match only). The hint only exposes the
 * first 4 characters plus `…`, so the result is safe to log.
 */
export function findSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = []
  const seen = new Set<SecretKind>()
  for (const { kind, pattern } of SECRET_PATTERNS) {
    const match = pattern.exec(text)
    if (!match || seen.has(kind)) continue
    seen.add(kind)
    findings.push({ kind, hint: `${match[0].slice(0, 4)}…` })
  }
  return findings
}

/** Unique kinds of secrets found in `text` (empty array when none). */
export function scanSecrets(text: string): SecretKind[] {
  return findSecrets(text).map((finding) => finding.kind)
}
