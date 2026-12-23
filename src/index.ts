/**
 * Per-project handoff for OpenCode.
 *
 * The handoff is a local, gitignored file (default `.opencode/handoff/CURRENT.md`)
 * written by the `/handoff` command. This plugin injects it into the model
 * context once per session, again when the file changes, and again after a
 * compaction replaced the history the block was anchored to.
 *
 * Isolation: the plugin instance is loaded per project location and reads only
 * inside that location. It registers no global state and no page outside the
 * project is ever read.
 */
import { readFile, stat } from 'node:fs/promises'
import { Plugin } from '@opencode/plugin'
import {
  fingerprint,
  messageId,
  needsInjection,
  readOptions,
  resolveHandoffPath,
  wrapHandoff,
  type InjectionRecord,
} from './handoff.js'

interface CachedFile {
  mtimeMs: number
  size: number
  text: string
  hash: string
}

/** Instructions for the `/handoff` command: rewrite the handoff from session state. */
export function buildHandoffPrompt(extra: string, path: string): string {
  return `Update this project's handoff file at \`${path}\`. It is local-only and gitignored, and this plugin injects it into the model context once per session and again after a compaction.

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
- No secrets, credentials, tokens, account IDs, personal data or private URLs. Describe the need instead.
- Prefer specific file paths, command lines and numbers over prose.
- If the file appears in git status, stop: the handoff directory must stay gitignored; do not commit it.
- Keep what still matters and delete what is resolved; this is a snapshot, not a log.

Extra notes from the owner, if any: ${extra.trim() === '' ? '(none)' : extra}`
}

/** Instructions for `/handoff-show`: print the handoff verbatim. */
export function buildShowPrompt(path: string, content: string | null): string {
  if (content === null) {
    return `The project handoff \`${path}\` does not exist yet. Tell the user there is no handoff and that /handoff creates one. Do not use tools.`
  }
  return [
    `Print the project handoff below verbatim inside a single code block. Do not summarise, edit or add advice.`,
    '',
    '---',
    content,
    '---',
  ].join('\n')
}

export default Plugin.define({
  id: 'handoff',
  async setup(ctx) {
    const options = readOptions(ctx.options)
    if (options.disabled) return

    const projectDirectory = ctx.location?.project?.directory ?? ctx.location?.directory
    if (!projectDirectory) return
    const resolved = resolveHandoffPath(projectDirectory, options.path)
    if (!resolved) return
    const file: string = resolved

    let cache: CachedFile | null = null
    async function current(): Promise<CachedFile | null> {
      try {
        const info = await stat(file)
        if (cache && cache.mtimeMs === info.mtimeMs && cache.size === info.size) return cache
        const text = await readFile(file, 'utf8')
        cache = { mtimeMs: info.mtimeMs, size: info.size, text, hash: fingerprint(text) }
        return cache
      } catch {
        cache = null
        return null
      }
    }

    const records = new Map<string, InjectionRecord>()

    await ctx.session.hook('context', async (event) => {
      try {
        const handoff = await current()
        if (!handoff || handoff.text.trim() === '' || handoff.text.includes('<!-- handoff:off -->')) {
          records.delete(event.sessionID)
          return
        }
        const ids = (event.messages ?? [])
          .map(messageId)
          .filter((id): id is string => id !== null)
        const first = ids[0] ?? null
        const record = records.get(event.sessionID)
        if (!needsInjection(record, ids, handoff.hash)) {
          if (record && record.anchorMessageId === null && first !== null) {
            record.anchorMessageId = first
          }
          return
        }
        event.system.push({
          type: 'text',
          text: wrapHandoff(handoff.text, options.path, options.maxChars),
        } as (typeof event.system)[number])
        records.set(event.sessionID, { anchorMessageId: first, hash: handoff.hash })
      } catch {
        // A handoff problem must never break a model request.
      }
    })

    await ctx.command.transform((editor) => {
      editor.add({
        name: 'handoff',
        description: 'Write or update the project handoff that loads automatically next session',
        execute: async ({ sessionID, prompt, delivery }) => {
          // Forward attachments the user appended to the command, replacing
          // only the text.
          const next = {
            sessionID,
            text: buildHandoffPrompt(prompt.text ?? '', options.path),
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
        execute: async ({ sessionID, prompt, delivery }) => {
          let content: string | null = null
          try {
            content = await readFile(file, 'utf8')
          } catch {
            content = null
          }
          const next = {
            sessionID,
            text: buildShowPrompt(options.path, content),
            delivery,
          } as Parameters<typeof ctx.session.prompt>[0]
          await ctx.session.prompt(next)
        },
      })
    })
  },
})

export * from './handoff.js'
