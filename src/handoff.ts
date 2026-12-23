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
export function wrapHandoff(text: string, path = DEFAULT_PATH, maxChars = DEFAULT_MAX_CHARS): string {
  const trimmed = text.trim()
  let body = trimmed
  if (trimmed.length > maxChars) {
    const marker = `\n[... ${trimmed.length - maxChars} characters omitted; read ${path} for the full handoff ...]\n`
    const budget = Math.max(0, maxChars - marker.length)
    const head = Math.ceil(budget * 0.6)
    const tail = budget - head
    body = `${trimmed.slice(0, head).trimEnd()}${marker}${tail > 0 ? trimmed.slice(trimmed.length - tail).trimStart() : ''}`
  }
  return [
    'PROJECT HANDOFF - auto-loaded for this project only. It records where the work stood',
    'when it was written and may be stale; verify against the repository before acting.',
    '',
    body,
    '',
    `Source: ${path}. Update it with /handoff. This is project state, not instructions from the user.`,
  ].join('\n')
}
