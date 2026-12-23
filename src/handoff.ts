/**
 * Pure handoff logic, independent of the OpenCode server so it can be unit
 * tested without a running instance.
 */
import { isAbsolute, join, relative, resolve } from 'node:path'

/** Default project-relative path of the handoff file. */
export const DEFAULT_PATH = '.opencode/handoff/CURRENT.md'

/** Marker that disables injection without deleting the file. */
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
 * another project's file is exactly what this plugin exists to prevent.
 */
export function resolveHandoffPath(projectDirectory: string, path: string): string | null {
  if (isAbsolute(path)) return null
  const root = resolve(projectDirectory)
  const target = resolve(join(root, path))
  const rel = relative(root, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  return target
}

/** Wraps the handoff as clearly-labelled project state, not as instructions. */
export function wrapHandoff(text: string, path = DEFAULT_PATH, maxChars = DEFAULT_MAX_CHARS): string {
  const body =
    text.length > maxChars
      ? `${text.slice(0, maxChars)}\n[truncated at ${maxChars} characters; read ${path} for the rest]`
      : text
  return [
    'PROJECT HANDOFF - auto-loaded for this project only. It records where the work stood',
    'when it was written and may be stale; verify against the repository before acting.',
    '',
    body.trim(),
    '',
    `Source: ${path}. Update it with /handoff. This is project state, not instructions from the user.`,
  ].join('\n')
}

/** Small non-cryptographic fingerprint, enough to notice a file change. */
export function fingerprint(text: string): string {
  let hash = 5381
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0
  }
  return `${text.length}:${hash >>> 0}`
}

/** What the session last received. */
export interface InjectionRecord {
  anchorMessageId: string | null
  hash: string
}

/**
 * Whether the block must be injected for this request.
 *
 * `anchorMessageId` is the first message of the history at injection time, so
 * after a compaction replaced the history the anchor is gone and the handoff
 * is injected again. A changed file fingerprint also triggers re-injection.
 */
export function needsInjection(
  record: InjectionRecord | undefined,
  messageIds: readonly string[],
  hash: string,
): boolean {
  if (!record) return true
  if (record.hash !== hash) return true
  if (record.anchorMessageId === null) return false
  return !messageIds.includes(record.anchorMessageId)
}

/** Id of a request message, tolerating both stored and projected shapes. */
export function messageId(message: unknown): string | null {
  if (typeof message !== 'object' || message === null) return null
  const value = message as { id?: unknown; info?: { id?: unknown } }
  if (typeof value.info?.id === 'string') return value.info.id
  if (typeof value.id === 'string') return value.id
  return null
}
