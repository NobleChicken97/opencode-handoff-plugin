#!/usr/bin/env node
/**
 * Deterministic end-to-end suite: drives a real `opencode` binary against the
 * built package and a local OpenAI-compatible fake model server. No network or
 * real model call is made; every assertion is on the requests OpenCode sent.
 *
 *   npm run build && node tests/e2e-fake-model.mjs
 *
 * OpenCode is run with an isolated home/config directory, so plugins,
 * providers, MCP servers and credentials from your own OpenCode setup do not
 * affect the run. The project config points a custom provider at the fake
 * server (see tests/fake-model-server.mjs).
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CHILD_PROMPT_MARKER,
  MODEL_ID,
  isAgentRequest,
  lastUserText,
  startFakeModelServer,
  systemText,
} from './fake-model-server.mjs'
import { SHOW_BEGIN, SHOW_END } from '../dist/index.js'
import {
  createSuite,
  makeIsolatedProfile,
  makeSymlinkOrSkip,
  runGit,
  runOpenCode,
} from './e2e-util.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pluginPath = root.replaceAll('\\', '/')
const WRAPPER_LABEL = 'PROJECT HANDOFF - auto-loaded for this project only.'
const HANDOFF_MARKER = 'HANDOFF-MARKER-7f3a'
const PROVIDER_ID = 'fake'
const MODEL_REF = `${PROVIDER_ID}/${MODEL_ID}`

const HANDOFF = `# Handoff
Updated: 2026-12-24

## State
${HANDOFF_MARKER}: parseLine works for title|due lines.

## Next steps
1. Add list(lines) in tasks.js.

## Do not
- Do not rewrite parseLine.
`

const suite = createSuite()
const projects = []
const profile = makeIsolatedProfile()
const server = await startFakeModelServer()
let runCounter = 0

function writeConfig(dir, { plugin = true, options } = {}) {
  const config = {
    providers: {
      [PROVIDER_ID]: {
        name: 'Fake OpenAI-compatible provider',
        package: '@opencode/ai/providers/openai-compatible',
        settings: {
          baseURL: server.baseURL,
          apiKey: 'test-key',
        },
        models: {
          [MODEL_ID]: {
            name: 'Fake model',
            capabilities: { tools: true },
          },
        },
      },
    },
    model: MODEL_REF,
  }
  if (plugin) {
    config.plugins = options ? [{ package: pluginPath, options }] : [pluginPath]
  }
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify(config, null, 2))
}

function makeProject({ plugin = true, handoff, options } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-fake-e2e-'))
  projects.push(dir)
  writeConfig(dir, { plugin, options })
  writeFileSync(
    join(dir, 'tasks.js'),
    "export function parseLine(line) {\n  const [title, due] = line.split('|')\n  return { title: title.trim(), due: (due ?? '').trim() }\n}\n",
  )
  if (handoff !== undefined) {
    mkdirSync(join(dir, '.opencode', 'handoff'), { recursive: true })
    writeFileSync(join(dir, '.opencode', 'handoff', 'CURRENT.md'), handoff)
  }
  return dir
}

function initGit(dir) {
  runGit(dir, ['init', '-q'])
  runGit(dir, ['config', 'user.email', 'handoff-test@example.com'])
  runGit(dir, ['config', 'user.name', 'Handoff Test'])
}

async function runModel(dir, prompt, { printLogs = false } = {}) {
  server.reset()
  runCounter += 1
  const args = [
    '--standalone',
    '--auto',
    '--title',
    `fake e2e ${runCounter}`,
    '--model',
    MODEL_REF,
  ]
  if (printLogs) args.push('--print-logs')
  args.push(prompt)
  const result = await runOpenCode(
    dir,
    args,
    { env: profile.env },
  )
  const requests = server.requests.slice()
  assert.equal(
    result.status,
    0,
    `opencode exited ${result.status}: ${result.output.slice(-500)}`,
  )
  return {
    ...result,
    requests,
    agent: requests.filter(isAgentRequest),
  }
}

function assertHandoffEverywhere(agentRequests, marker) {
  assert.ok(agentRequests.length > 0, 'no agent-loop request was recorded')
  for (const [index, request] of agentRequests.entries()) {
    const system = systemText(request)
    assert.ok(
      system.includes(WRAPPER_LABEL),
      `agent request ${index + 1} has no PROJECT HANDOFF wrapper`,
    )
    assert.ok(
      system.includes(marker),
      `agent request ${index + 1} is missing marker ${marker}`,
    )
  }
}

function assertNoHandoff(requests, markers) {
  for (const [index, request] of requests.entries()) {
    const raw = JSON.stringify(request.body)
    assert.ok(
      !raw.includes(WRAPPER_LABEL),
      `request ${index + 1} unexpectedly contains the handoff wrapper`,
    )
    for (const marker of markers) {
      assert.ok(
        !raw.includes(marker),
        `request ${index + 1} unexpectedly contains marker ${marker}`,
      )
    }
  }
}

try {
  await suite.scenario('tool call: handoff is in every agent-loop request, including after a tool result', async () => {
    const dir = makeProject({ handoff: HANDOFF })
    const run = await runModel(dir, 'TOOLTEST: read tasks.js, then reply with OK.')
    assert.ok(
      run.agent.length >= 2,
      `expected at least 2 agent-loop requests (initial + after tool result), got ${run.agent.length}`,
    )
    assert.ok(
      run.requests.some(
        (request) =>
          Array.isArray(request.body.messages) &&
          request.body.messages.some((message) => message?.role === 'tool'),
      ),
      'no recorded request carried a tool result',
    )
    assertHandoffEverywhere(run.agent, HANDOFF_MARKER)
  })

  await suite.scenario('subagent: child session requests also contain the handoff', async () => {
    const dir = makeProject({ handoff: HANDOFF })
    const run = await runModel(
      dir,
      'SUBAGENTTEST: spawn an explore subagent, then reply with OK.',
    )
    const parent = run.agent.filter((request) => lastUserText(request).includes('SUBAGENTTEST'))
    const child = run.requests.filter((request) =>
      lastUserText(request).includes(CHILD_PROMPT_MARKER),
    )
    assert.ok(
      parent.length >= 2,
      `expected at least 2 parent agent-loop requests, got ${parent.length}`,
    )
    assert.ok(child.length >= 1, 'expected at least 1 child-session request')
    assertHandoffEverywhere(parent, HANDOFF_MARKER)
    assertHandoffEverywhere(child, HANDOFF_MARKER)
  })

  await suite.scenario('truncation: maxChars keeps the head and tail markers', async () => {
    const headMarker = 'HEAD-MARKER-4c1d'
    const tailMarker = 'TAIL-DO-NOT-MARKER-9e2b'
    const long = `# Handoff\n${headMarker}\n${'x'.repeat(3000)}\n${tailMarker}\n`
    const dir = makeProject({ handoff: long, options: { maxChars: 300 } })
    const run = await runModel(dir, 'Reply with OK.')
    assert.ok(run.agent.length >= 1, 'no agent-loop request was recorded')
    const system = systemText(run.agent[0])
    assert.ok(system.includes(headMarker), 'truncated handoff lost the head marker')
    assert.ok(system.includes(tailMarker), 'truncated handoff lost the tail marker')
    assert.match(system, /characters omitted/)
  })

  await suite.scenario('isolation: other projects record zero handoff mentions', async () => {
    const otherMarker = 'B-HANDOFF-MARKER-55aa'

    const dirA = makeProject({ handoff: HANDOFF })
    const runA = await runModel(dirA, 'Reply with OK.')
    assertHandoffEverywhere(runA.agent, HANDOFF_MARKER)

    // No plugin, even with a handoff file on disk.
    const dirNoPlugin = makeProject({
      plugin: false,
      handoff: `# Handoff\n${otherMarker}\n`,
    })
    const runNoPlugin = await runModel(dirNoPlugin, 'Reply with OK.')
    assert.ok(runNoPlugin.agent.length >= 1, 'no-plugin run made no agent request')
    assertNoHandoff(runNoPlugin.requests, [HANDOFF_MARKER, otherMarker])

    // Plugin active, but this project has no handoff file of its own.
    const dirPluginNoFile = makeProject({})
    const runPluginNoFile = await runModel(dirPluginNoFile, 'Reply with OK.')
    assert.ok(runPluginNoFile.agent.length >= 1, 'second project made no agent request')
    assertNoHandoff(runPluginNoFile.requests, [HANDOFF_MARKER, otherMarker])
  })

  await suite.scenario('tracked handoff: skipped with a warning, never injected', async () => {
    const dir = makeProject({ handoff: HANDOFF })
    initGit(dir)
    runGit(dir, ['add', '-f', '.opencode/handoff/CURRENT.md'])
    runGit(dir, ['commit', '-q', '-m', 'track handoff'])
    const run = await runModel(dir, 'Reply with OK.', { printLogs: true })
    assert.ok(run.agent.length >= 1, 'no agent-loop request was recorded')
    assertNoHandoff(run.requests, [HANDOFF_MARKER])
    assert.match(
      run.output,
      /\[opencode-handoff\] skipped: the handoff file is tracked by git \(\.opencode\/handoff\/CURRENT\.md\)/,
    )
  })

  await suite.scenario('headless /handoff-show: prompt hook rewrites the raw prompt into the sentinel-wrapped handoff', async () => {
    const dir = makeProject({ handoff: HANDOFF })
    const run = await runModel(dir, '/handoff-show')
    assert.ok(run.agent.length >= 1, 'no agent-loop request was recorded')
    const userText = lastUserText(run.agent[0])
    assert.notEqual(userText, '/handoff-show')
    assert.ok(
      userText.includes(`${SHOW_BEGIN}\n${HANDOFF}\n${SHOW_END}`),
      `admitted prompt did not carry the sentinel-wrapped handoff: ${userText.slice(0, 300)}`,
    )
    assertHandoffEverywhere(run.agent, HANDOFF_MARKER)
  })

  await suite.scenario('headless /handoff with notes: prompt hook rewrites into write instructions with HEAD', async () => {
    const dir = makeProject({})
    initGit(dir)
    runGit(dir, ['add', '-A'])
    runGit(dir, ['commit', '-q', '-m', 'init'])
    const head = runGit(dir, ['rev-parse', '--short', 'HEAD']).trim().toLowerCase()
    const run = await runModel(dir, '/handoff HEADLESS-NOTE-XYZ')
    assert.ok(run.agent.length >= 1, 'no agent-loop request was recorded')
    const userText = lastUserText(run.agent[0])
    assert.notEqual(userText, '/handoff HEADLESS-NOTE-XYZ')
    assert.ok(
      userText.includes("Update this project's handoff file at `.opencode/handoff/CURRENT.md`."),
      `admitted prompt was not the write prompt: ${userText.slice(0, 200)}`,
    )
    assert.ok(userText.includes('HEADLESS-NOTE-XYZ'), 'owner notes were dropped')
    assert.ok(userText.includes(`Commit: ${head}`), `HEAD ${head} missing from prompt`)
    assert.ok(userText.includes('## Next steps'))
    assert.ok(userText.includes('git check-ignore -q .opencode/handoff/CURRENT.md'))
    assert.ok(!userText.startsWith('/handoff'))
  })

  await suite.scenario('staleness: moved HEAD adds the STALE note to the injected handoff', async () => {
    const dir = makeProject({})
    initGit(dir)
    runGit(dir, ['add', '-A'])
    runGit(dir, ['commit', '-q', '-m', 'first'])
    const oldHead = runGit(dir, ['rev-parse', '--short', 'HEAD']).trim().toLowerCase()
    writeFileSync(
      join(dir, 'tasks.js'),
      "export function parseLine(line) {\n  return { title: line.trim(), due: '' }\n}\n",
    )
    runGit(dir, ['add', 'tasks.js'])
    runGit(dir, ['commit', '-q', '-m', 'second'])
    const newHead = runGit(dir, ['rev-parse', '--short', 'HEAD']).trim().toLowerCase()
    assert.notEqual(oldHead, newHead)
    mkdirSync(join(dir, '.opencode', 'handoff'), { recursive: true })
    writeFileSync(
      join(dir, '.opencode', 'handoff', 'CURRENT.md'),
      `# Handoff\n\n## State\nCommit: ${oldHead}\nSTALE-HANDOFF-MARKER-1c9e\n`,
    )
    const run = await runModel(dir, 'Reply with OK.')
    assert.ok(run.agent.length >= 1, 'no agent-loop request was recorded')
    const system = systemText(run.agent[0])
    assert.ok(system.includes('STALE-HANDOFF-MARKER-1c9e'))
    assert.ok(
      system.includes(`STALE: written at commit ${oldHead}; HEAD is now ${newHead}`),
      `missing STALE note for ${oldHead} -> ${newHead}`,
    )
  })

  await suite.scenario('secret scan: a token skips injection, logs a masked warning, and never leaks the value', async () => {
    const token = ['ghp_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('')
    assert.match(token, /^ghp_[A-Za-z0-9]{36}$/)
    const dir = makeProject({
      handoff: `# Handoff\n\n## State\nUse token ${token} for the API.\nSECRET-HANDOFF-MARKER-2b7e\n`,
    })
    const run = await runModel(dir, 'Reply with OK.', { printLogs: true })
    assert.ok(run.agent.length >= 1, 'no agent-loop request was recorded')
    assertNoHandoff(run.requests, ['SECRET-HANDOFF-MARKER-2b7e'])
    assert.ok(
      !JSON.stringify(run.requests).includes(token),
      'the full token appeared in a recorded request',
    )
    assert.match(
      run.output,
      /\[opencode-handoff\] skipped: possible secret\(s\) in the handoff file/,
    )
    assert.match(run.output, /github-token: ghp_…/)
    assert.ok(!run.output.includes(token), 'the full token appeared in CLI output')
  })

  await suite.scenario('off directive: only the first non-empty line disables injection; prose mention does not', async () => {
    const offDir = makeProject({
      handoff: `<!-- handoff:off -->\n# Handoff\nOFF-HANDOFF-MARKER-6d1c\n`,
    })
    const offRun = await runModel(offDir, 'Reply with OK.')
    assert.ok(offRun.agent.length >= 1, 'no agent-loop request was recorded')
    assertNoHandoff(offRun.requests, ['OFF-HANDOFF-MARKER-6d1c'])

    const proseDir = makeProject({
      handoff: `# Handoff\nNote: add <!-- handoff:off --> as the first line to pause this.\nPROSE-HANDOFF-MARKER-8a2f\n`,
    })
    const proseRun = await runModel(proseDir, 'Reply with OK.')
    assertHandoffEverywhere(proseRun.agent, 'PROSE-HANDOFF-MARKER-8a2f')
  })

  await suite.scenario('symlink outside the project is not injected', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'handoff-fake-outside-'))
    projects.push(outside)
    const secret = join(outside, 'secret.md')
    writeFileSync(secret, '# Handoff\nOUTSIDE-HANDOFF-MARKER-3f9c\n')
    const dir = makeProject({})
    mkdirSync(join(dir, '.opencode', 'handoff'), { recursive: true })
    const link = join(dir, '.opencode', 'handoff', 'CURRENT.md')
    makeSymlinkOrSkip(secret, link)
    const run = await runModel(dir, 'Reply with OK.')
    assert.ok(run.agent.length >= 1, 'no agent-loop request was recorded')
    assertNoHandoff(run.requests, ['OUTSIDE-HANDOFF-MARKER-3f9c'])
  })
} finally {
  await server.close().catch(() => {})
  for (const dir of projects) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
  try {
    rmSync(profile.dir, { recursive: true, force: true })
  } catch {}
}

suite.finish('fake-model end-to-end')
