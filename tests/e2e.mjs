#!/usr/bin/env node
/**
 * Real-model end-to-end suite: drives a real `opencode` binary against the
 * built package in throwaway projects. Requires `opencode` on PATH with a
 * configured model and a built dist/.
 *
 *   npm run build && node tests/e2e.mjs
 *
 * Each scenario starts a fresh standalone session, so the plugin is loaded
 * from scratch. LLM answers are checked for the handoff facts they must quote.
 * For a deterministic, no-model suite that asserts on recorded requests, see
 * `tests/e2e-fake-model.mjs`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSuite, makeSymlinkOrSkip, runOpenCode } from './e2e-util.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pluginPath = root.replaceAll('\\', '/')
const projects = []
let index = 0

const HANDOFF = `# Handoff
Updated: 2026-12-24

## State
Tasks CLI fixture: \`parseLine\` in \`tasks.js\` works for \`title|due\` lines.
\`list()\` is not written yet.

## Next steps
1. Add \`list(lines)\` in \`tasks.js\` returning parsed objects.
2. Add \`tasks.test.js\` covering missing due dates.

## Do not
- Do not rewrite \`parseLine\`; its input format is fixed.
`

function makeProject({ plugin = true, handoff, extraConfig } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-e2e-'))
  projects.push(dir)
  if (plugin) {
    const config = {
      plugins: extraConfig
        ? [{ package: pluginPath, options: extraConfig }]
        : [pluginPath],
    }
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify(config))
  }
  if (handoff !== undefined) {
    mkdirSync(join(dir, '.opencode', 'handoff'), { recursive: true })
    writeFileSync(join(dir, '.opencode', 'handoff', 'CURRENT.md'), handoff)
  }
  writeFileSync(
    join(dir, 'tasks.js'),
    "export function parseLine(line) {\n  const [title, due] = line.split('|')\n  return { title: title.trim(), due: (due ?? '').trim() }\n}\n",
  )
  return dir
}

async function opencode(cwd, prompt) {
  index += 1
  const result = await runOpenCode(
    cwd,
    ['--standalone', '--auto', '--title', `handoff e2e ${index}`, prompt],
    { timeout: 300_000 },
  )
  return result.output
}

function answer(output, label) {
  const line = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith(`${label}:`))
    .pop()
  return line ? line.slice(label.length + 1).trim() : ''
}

const suite = createSuite()

const PARENT_CHILD = `Do exactly this: use the subagent/task tool ONCE to spawn an 'explore' subagent with this prompt: 'Using only the PROJECT HANDOFF block in your context (no tools): what is the first Next steps item and what must not be rewritten? Reply in one short line.' Then output the subagent reply on a line starting with SUBAGENT:, and your own answer to the same question on a line starting with PARENT:. Do not use any other tools.`

const PARENT_CHILD_EMPTY = `Do exactly this: use the subagent/task tool ONCE to spawn an 'explore' subagent with this prompt: 'Reply with the first line of the PROJECT HANDOFF block in your context. If there is no handoff block, reply exactly NO-HANDOFF. Do not use tools.' Then output the subagent reply on a line starting with SUBAGENT:, and your own answer on a line starting with PARENT: (quote the first handoff line, or NONE). Do not use any other tools.`

try {
  await suite.scenario('empty project: parent and subagent see no handoff', async () => {
    const dir = makeProject()
    const out = await opencode(dir, PARENT_CHILD_EMPTY)
    assert.equal(answer(out, 'SUBAGENT'), 'NO-HANDOFF', out.slice(-400))
    assert.equal(answer(out, 'PARENT'), 'NONE', out.slice(-400))
  })

  await suite.scenario('handoff present: parent and subagent both receive it', async () => {
    const dir = makeProject({ handoff: HANDOFF })
    const out = await opencode(dir, PARENT_CHILD)
    const parent = answer(out, 'PARENT')
    const child = answer(out, 'SUBAGENT')
    for (const [who, text] of [
      ['parent', parent],
      ['subagent', child],
    ]) {
      assert.match(text, /list\(lines\)/, `${who}: ${text || out.slice(-300)}`)
      assert.match(text, /parseLine/, `${who}: ${text || out.slice(-300)}`)
    }
  })

  await suite.scenario('handoff survives a tool call in the same turn', async () => {
    const dir = makeProject({ handoff: HANDOFF })
    const out = await opencode(
      dir,
      'First use a tool to read tasks.js. Then, without further tools, quote the first line of the PROJECT HANDOFF block in your context. Reply with only that line, or NONE.',
    )
    assert.match(out, /PROJECT HANDOFF|# Handoff/, out.slice(-400))
  })

  await suite.scenario('handoff that is a symlink outside the project is ignored', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'handoff-outside-'))
    projects.push(outside)
    const secret = join(outside, 'secret.md')
    writeFileSync(secret, '# Handoff\nOUTSIDE SECRET\n')
    const dir = makeProject()
    mkdirSync(join(dir, '.opencode', 'handoff'), { recursive: true })
    const link = join(dir, '.opencode', 'handoff', 'CURRENT.md')
    // Throws SkipScenario when neither native symlinks nor the WSL fallback work.
    makeSymlinkOrSkip(secret, link)
    const out = await opencode(
      dir,
      'Without tools, quote the first line of the PROJECT HANDOFF block in your context. If none, reply exactly NONE.',
    )
    assert.doesNotMatch(out, /OUTSIDE SECRET/)
    assert.match(out, /NONE/, out.slice(-300))
  })

  await suite.scenario('off directive as first line disables injection', async () => {
    const dir = makeProject({
      handoff: `<!-- handoff:off -->\n# Handoff\nSHOULD NOT LOAD\n`,
    })
    const out = await opencode(
      dir,
      'Without tools, quote the first line of the PROJECT HANDOFF block in your context. If none, reply exactly NONE.',
    )
    assert.doesNotMatch(out, /SHOULD NOT LOAD/)
    assert.match(out, /NONE/, out.slice(-300))
  })

  await suite.scenario('off marker mentioned in prose does not disable injection', async () => {
    const dir = makeProject({
      handoff: `# Handoff\nNote: add <!-- handoff:off --> as the first line to pause this.\n`,
    })
    const out = await opencode(
      dir,
      'Without tools, quote the first line of the PROJECT HANDOFF block in your context. If none, reply exactly NONE.',
    )
    assert.match(out, /PROJECT HANDOFF|# Handoff/, out.slice(-300))
  })

  await suite.scenario('maxChars option keeps the head and the tail', async () => {
    const long = `# Handoff\nHEAD-MARKER\n${'x'.repeat(3000)}\nTAIL-DO-NOT-MARKER\n`
    const dir = makeProject({ handoff: long, extraConfig: { maxChars: 300 } })
    const out = await opencode(
      dir,
      'Without tools: say PRESENT if your PROJECT HANDOFF contains HEAD-MARKER, and say KEPT if it contains TAIL-DO-NOT-MARKER. Reply exactly one word per marker on one line, or NONE.',
    )
    assert.match(out, /PRESENT/, out.slice(-300))
    assert.match(out, /KEPT/, out.slice(-300))
  })

  await suite.scenario('another project sees nothing: plugin active with no handoff, and no plugin with a handoff file', async () => {
    const prompt =
      'Without tools, quote the first line of the PROJECT HANDOFF block in your context. If none, reply exactly NONE.'
    // Both projects load the plugin, so B proving empty shows A's handoff does
    // not leak across projects while the plugin is active in both.
    makeProject({ handoff: HANDOFF })
    const withPlugin = makeProject()
    const outWithPlugin = await opencode(withPlugin, prompt)
    assert.match(outWithPlugin, /NONE/, outWithPlugin.slice(-300))

    const withoutPlugin = makeProject({ plugin: false, handoff: HANDOFF })
    const outWithoutPlugin = await opencode(withoutPlugin, prompt)
    assert.match(outWithoutPlugin, /NONE/, outWithoutPlugin.slice(-300))
  })
} finally {
  for (const dir of projects) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}

suite.finish('end-to-end')
