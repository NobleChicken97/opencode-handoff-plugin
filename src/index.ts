/**
 * Per-project handoff for OpenCode.
 *
 * The handoff is a local, gitignored file (default `.opencode/handoff/CURRENT.md`)
 * written by the `/handoff` command. The `context` hook adds it as a system
 * part to every agent-loop request (the system part is per-request, not
 * persisted history), so it stays available across tool continuations and
 * after compaction. The file is re-read only when its mtime or size changes.
 *
 * Isolation: the plugin instance is loaded per project location and reads only
 * inside that location. Symlinks are followed before the containment check, so
 * a handoff that links to a file outside the project is never injected.
 */
import { execFile } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import type { Plugin as OpenCodePlugin } from '@opencode/plugin'
import {
  DEFAULT_PATH,
  OFF_MARKER,
  findSecrets,
  isDisabled,
  isInside,
  isTracked,
  parseRecordedCommit,
  readOptions,
  resolveHandoffPath,
  resolveHead,
  stalenessNote,
  wrapHandoff,
  type GitResult,
  type GitRunner,
  type SecretFinding,
} from './handoff.js'

interface CachedFile {
  mtimeMs: number
  size: number
  text: string
}

/** Run git with an argument array (never a shell string); failures are data. */
const runGit: GitRunner = (cwd, args) =>
  new Promise<GitResult>((resolvePromise) => {
    execFile('git', [...args], { cwd, timeout: 3000, windowsHide: true }, (error, stdout) => {
      if (!error) {
        resolvePromise({ code: 0, stdout: String(stdout ?? '') })
        return
      }
      const raw = (error as { code?: unknown }).code
      resolvePromise({ code: typeof raw === 'number' ? raw : 1, stdout: String(stdout ?? '') })
    })
  })

/** Instructions for the `/handoff` command: rewrite the handoff from session state. */
export function buildHandoffPrompt(extra: string, path: string, head: string | null = null): string {
  const slash = path.lastIndexOf('/')
  const ignoreRule = slash > 0 ? `${path.slice(0, slash + 1)}` : path
  const commit = typeof head === 'string' && head.trim() !== '' ? head.trim() : null
  const commitRule = commit
    ? `- Commit line: this repository's HEAD is \`${commit}\`. In the \`## State\` section write the line \`Commit: ${commit}\` (or \`- Commit: ${commit}\` as its first bullet) recording the commit the handoff was written at.`
    : `- Commit line: this is not a git repository or it has no commits yet; say so in \`## State\` and omit any \`Commit:\` line.`
  return `Update this project's handoff file at \`${path}\`. It is local-only and gitignored, and this plugin adds it to the system context on every agent-loop model request (so it survives tool calls and compaction).

Write it from the current session state, in this exact shape, under 4 KB:

# Handoff
Updated: <date>

## State
What is done, what is in flight, and the exact commit/branch if known.

## Next steps
Ordered, concrete, each one small enough to start.

## Open questions
Anything the owner must decide, with the options and your recommendation.

## Last verified
The exact commands last run and their real results. Never write a claim you did not verify.

## Do not
Things that look tempting but are wrong (paths not to touch, unsafe deploys, stale assumptions), each with one line of why.

Rules:
- Ignore rule first: if this is a git repository, run \`git check-ignore -q ${path}\`. If it is NOT ignored, add \`${ignoreRule}\` to \`.gitignore\` (create the file if needed) before writing the handoff, and say that you did. If this is not a git repository, skip this step.
${commitRule}
- No secrets, credentials, tokens, account IDs, personal data or private URLs. Describe the need instead.
- Prefer specific file paths, command lines and numbers over prose.
- If the file appears in git status, stop: the handoff directory must stay gitignored; do not commit it.
- Keep what still matters and delete what is resolved; this is a snapshot, not a log.

Extra notes from the owner, if any: ${extra.trim() === '' ? '(none)' : extra}`
}

/**
 * Sentinel lines that frame the echoed handoff in `/handoff-show` output.
 * Plugin command `execute` returns `Promise<void>` and OpenCode's server
 * renders nothing from it, so the content goes through a model call; the
 * sentinels bound what the model was asked to copy.
 */
export const SHOW_BEGIN = '<<<OPENCODE-HANDOFF-BEGIN>>>'
export const SHOW_END = '<<<OPENCODE-HANDOFF-END>>>'

/** Instructions for `/handoff-show`: print the handoff verbatim. */
export function buildShowPrompt(path: string, content: string | null): string {
  if (content === null) {
    return `The project handoff \`${path}\` does not exist yet. Tell the user there is no handoff and that /handoff creates one. Do not use tools.`
  }
  return [
    `Output the project handoff file \`${path}\` verbatim. Make no changes and add no commentary.`,
    `Use exactly this format: the opening sentinel on its own line, then the file content character-for-character, then the closing sentinel on its own line. Do not wrap it in a code fence.`,
    '',
    SHOW_BEGIN,
    content,
    SHOW_END,
  ].join('\n')
}

const plugin: OpenCodePlugin.Plugin = {
  id: 'handoff',
  async setup(ctx) {
    const options = readOptions(ctx.options)
    if (options.disabled) return

    const projectDirectory = ctx.location?.project?.directory ?? ctx.location?.directory
    if (!projectDirectory) return
    const resolved = resolveHandoffPath(projectDirectory, options.path)
    if (!resolved) return
    const file: string = resolved

    // The real project root, used to confine the real (symlink-resolved) file.
    let realRoot: string
    try {
      realRoot = await realpath(projectDirectory)
    } catch {
      realRoot = resolve(projectDirectory)
    }

    // Project-relative POSIX path of the handoff, used for the git tracked
    // check and in logs.
    const relPath = relative(resolve(projectDirectory), file).replace(/\\/g, '/')

    let cache: CachedFile | null = null
    async function current(): Promise<CachedFile | null> {
      try {
        // Follow symlinks first: a handoff that is a link to a file outside the
        // project must not be injected, even though the link path is inside.
        const realFile = await realpath(file)
        if (!isInside(realRoot, realFile)) {
          cache = null
          return null
        }
        const info = await stat(realFile)
        if (cache && cache.mtimeMs === info.mtimeMs && cache.size === info.size) return cache
        const text = await readFile(realFile, 'utf8')
        cache = { mtimeMs: info.mtimeMs, size: info.size, text }
        return cache
      } catch {
        cache = null
        return null
      }
    }

    // Git helpers are memoized briefly: HEAD by a short TTL, the tracked check
    // by (mtime, size, HEAD) with a short TTL so `git add` is noticed promptly.
    const GIT_TTL_MS = 5000
    let headMemo: { value: string | null; at: number } | null = null
    async function headShort(): Promise<string | null> {
      const now = Date.now()
      if (headMemo && now - headMemo.at < GIT_TTL_MS) return headMemo.value
      const value = await resolveHead(projectDirectory, runGit)
      headMemo = { value, at: now }
      return value
    }

    let trackedMemo: { key: string; at: number; tracked: boolean } | null = null
    async function trackedFor(handoff: CachedFile, head: string | null): Promise<boolean> {
      const now = Date.now()
      const key = `${handoff.mtimeMs}:${handoff.size}:${head ?? ''}`
      if (trackedMemo && trackedMemo.key === key && now - trackedMemo.at < GIT_TTL_MS) {
        return trackedMemo.tracked
      }
      const tracked = await isTracked(projectDirectory, relPath, runGit)
      trackedMemo = { key, at: now, tracked }
      return tracked
    }

    let lastTrackedWarnKey: string | null = null
    let lastSecretWarnKey: string | null = null
    let secretCache: CachedFile | null = null
    let secretFindings: SecretFinding[] = []
    function findingsFor(handoff: CachedFile): SecretFinding[] {
      if (secretCache !== handoff) {
        secretCache = handoff
        secretFindings = findSecrets(handoff.text)
      }
      return secretFindings
    }

    await ctx.session.hook('context', async (event) => {
      try {
        const handoff = await current()
        if (!handoff || handoff.text.trim() === '' || isDisabled(handoff.text)) {
          return
        }
        const head = await headShort()
        const changeKey = `${handoff.mtimeMs}:${handoff.size}:${head ?? ''}`

        // A committed handoff would load automatically in every clone, so a
        // git-tracked handoff is never injected.
        if (await trackedFor(handoff, head)) {
          if (lastTrackedWarnKey !== changeKey) {
            lastTrackedWarnKey = changeKey
            console.warn(
              `[opencode-handoff] skipped: the handoff file is tracked by git (${relPath}); keep it local and gitignored`,
            )
          }
          return
        }
        lastTrackedWarnKey = null

        // Best-effort safety net: never inject what looks like a secret.
        const findings = findingsFor(handoff)
        if (findings.length > 0) {
          const secretKey = `${handoff.mtimeMs}:${handoff.size}`
          if (lastSecretWarnKey !== secretKey) {
            lastSecretWarnKey = secretKey
            const found = findings.map((finding) => `${finding.kind}: ${finding.hint}`).join(', ')
            console.warn(
              `[opencode-handoff] skipped: possible secret(s) in the handoff file (${found}); remove the secret or put ${OFF_MARKER} on the first line to pause injection`,
            )
          }
          return
        }
        lastSecretWarnKey = null

        const note = stalenessNote(parseRecordedCommit(handoff.text), head)
        // The system part is per-request, not persisted history: it must be
        // added on every agent-loop request (including tool continuations),
        // or the model loses the handoff after its first tool call.
        event.system.push({
          type: 'text',
          text: wrapHandoff(handoff.text, options.path, options.maxChars, note),
        } as (typeof event.system)[number])
      } catch {
        // A handoff problem must never break a model request.
      }
    })

    await ctx.command.transform((editor) => {
      editor.add({
        name: 'handoff',
        description: 'Write or update the project handoff that loads automatically next session',
        execute: async ({ sessionID, prompt, delivery }) => {
          const head = await resolveHead(projectDirectory, runGit)
          // Forward attachments the user appended to the command, replacing
          // only the text.
          const next = {
            sessionID,
            text: buildHandoffPrompt(prompt.text ?? '', options.path, head),
            delivery,
            ...(prompt.files ? { files: prompt.files } : {}),
            ...(prompt.agents ? { agents: prompt.agents } : {}),
            ...(prompt.skills ? { skills: prompt.skills } : {}),
          } as Parameters<typeof ctx.session.prompt>[0]
          await ctx.session.prompt(next)
        },
      })
      editor.add({
        name: 'handoff-show',
        description: 'Print the current project handoff',
        execute: async ({ sessionID, delivery }) => {
          const handoff = await current()
          const next = {
            sessionID,
            text: buildShowPrompt(options.path, handoff ? handoff.text : null),
            delivery,
          } as Parameters<typeof ctx.session.prompt>[0]
          await ctx.session.prompt(next)
        },
      })
    })
  },
}

export default plugin

export * from './handoff.js'
export { DEFAULT_PATH }
