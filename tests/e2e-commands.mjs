#!/usr/bin/env node
/**
 * Command-dispatch end-to-end suite: starts a real `opencode serve` against
 * the built package and drives the v2 server API directly. Requires `opencode`
 * on PATH and a built dist/.
 *
 *   npm run build && node tests/e2e-commands.mjs
 *
 * Checks that the plugin's commands are registered in GET /api/command and
 * that POST /api/session/:id/command runs their `execute` handlers (observed
 * as the user prompt admitted by `ctx.session.prompt`). This is the same
 * session.command path the TUI uses for slash commands. A local fake model
 * provider answers any model call, so no real model or API key is needed, and
 * each command runs in its own fresh session.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MODEL_ID, startFakeModelServer } from './fake-model-server.mjs'
import { makeIsolatedProfile, stripAnsi } from './e2e-util.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pluginPath = root.replaceAll('\\', '/')
const distEntry = join(root, 'dist', 'index.js')
if (!existsSync(distEntry)) {
  console.error(`missing ${distEntry}; run npm run build first`)
  process.exit(1)
}
const { SHOW_BEGIN, SHOW_END } = await import('../dist/index.js')

const MARKER = 'COMMANDS-E2E-HANDOFF-MARKER-7f3a'
const HANDOFF = `# Handoff
Updated: 2026-12-24

## State
${MARKER}: parseLine works.

## Do not
- Do not rewrite parseLine.`

const projects = []
let failures = 0

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolvePort(port))
    })
  })
}

function killTree(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      child.kill('SIGTERM')
    } catch {}
  }
}

function startServer(dir, port, env) {
  const args = ['serve', '--port', String(port), '--hostname', '127.0.0.1']
  const options = {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env, PWD: dir },
  }
  // opencode is a .cmd shim on Windows: it needs a shell.
  const child =
    process.platform === 'win32'
      ? spawn(['opencode', ...args].map((arg) => `"${arg}"`).join(' '), {
          ...options,
          shell: true,
        })
      : spawn('opencode', args, options)
  let output = ''
  const waiters = []
  const onData = (chunk) => {
    output += chunk.toString()
    for (const waiter of [...waiters]) waiter()
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  child.on('error', (error) => {
    output += `\n[spawn error] ${error.message}`
    for (const waiter of [...waiters]) waiter()
  })
  const waitFor = (pattern, timeoutMs) =>
    new Promise((resolveWait, rejectWait) => {
      const check = () => {
        if (pattern.test(stripAnsi(output))) {
          cleanup()
          resolveWait(stripAnsi(output))
        } else if (child.exitCode !== null) {
          cleanup()
          rejectWait(
            new Error(
              `opencode serve exited (${child.exitCode}): ${stripAnsi(output).slice(-400)}`,
            ),
          )
        }
      }
      const timer = setTimeout(() => {
        cleanup()
        rejectWait(
          new Error(
            `timed out waiting for ${pattern}: ${stripAnsi(output).slice(-400)}`,
          ),
        )
      }, timeoutMs)
      const cleanup = () => {
        clearTimeout(timer)
        const index = waiters.indexOf(check)
        if (index >= 0) waiters.splice(index, 1)
      }
      waiters.push(check)
      check()
    })
  return { child, waitFor, output: () => stripAnsi(output) }
}

function makeApi(base, password) {
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
  async function request(method, path, body) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: authorization,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`${method} ${path} -> ${response.status}: ${text.slice(0, 300)}`)
    }
    return text ? JSON.parse(text) : undefined
  }
  return { request }
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

async function waitForUserMessage(api, sessionID, label, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  let last = []
  while (Date.now() < deadline) {
    const page = await api.request('GET', `/api/session/${encodeURIComponent(sessionID)}/message`)
    last = page?.data ?? []
    const hit = last.find(
      (message) =>
        message.type === 'user' && typeof message.text === 'string' && predicate(message.text),
    )
    if (hit) return hit
    await sleep(250)
  }
  throw new Error(
    `no ${label} user message; got ${JSON.stringify(last.map((message) => [message.type, message.text?.slice(0, 60)]))}`,
  )
}

async function scenario(name, fn) {
  process.stdout.write(`- ${name} ... `)
  try {
    await fn()
    console.log('ok')
  } catch (error) {
    failures += 1
    console.log('FAIL')
    console.log(`    ${String(error?.message ?? error).split('\n')[0]}`)
  }
}

const fakeModel = await startFakeModelServer()
const profile = makeIsolatedProfile()
let server
try {
  const port = await freePort()
  const dir = mkdtempSync(join(tmpdir(), 'handoff-command-e2e-'))
  projects.push(dir)
  writeFileSync(
    join(dir, 'opencode.json'),
    JSON.stringify({
      providers: {
        fake: {
          name: 'Fake OpenAI-compatible provider',
          package: '@opencode/ai/providers/openai-compatible',
          settings: { baseURL: fakeModel.baseURL, apiKey: 'test-key' },
          models: {
            [MODEL_ID]: { name: 'Fake model', capabilities: { tools: true } },
          },
        },
      },
      model: `fake/${MODEL_ID}`,
      plugins: [pluginPath],
    }),
  )
  mkdirSync(join(dir, '.opencode', 'handoff'), { recursive: true })
  writeFileSync(join(dir, '.opencode', 'handoff', 'CURRENT.md'), HANDOFF)

  server = startServer(dir, port, profile.env)
  const listening = await server.waitFor(
    new RegExp(`server listening on http://127\\.0\\.0\\.1:${port}`),
    30_000,
  )
  assert.ok(listening.includes(`:${port}`))
  const withPassword = await server.waitFor(/server password \S+/, 10_000)
  const password = withPassword.match(/server password (\S+)/)[1]
  const base = `http://127.0.0.1:${port}`
  const api = makeApi(base, password)
  const location = `location%5Bdirectory%5D=${encodeURIComponent(dir)}`

  let showSessionID = ''

  await scenario('GET /api/command lists /handoff and /handoff-show', async () => {
    const deadline = Date.now() + 20_000
    let commands = []
    while (Date.now() < deadline) {
      const page = await api.request('GET', `/api/command?${location}`)
      commands = page?.data ?? []
      if (
        ['handoff', 'handoff-show'].every((name) =>
          commands.some((command) => command.name === name),
        )
      )
        break
      await sleep(250)
    }
    const handoff = commands.find((command) => command.name === 'handoff')
    const show = commands.find((command) => command.name === 'handoff-show')
    assert.ok(handoff, `handoff missing from ${commands.map((command) => command.name).join(', ')}`)
    assert.ok(show, `handoff-show missing from ${commands.map((command) => command.name).join(', ')}`)
    assert.equal(
      handoff.description,
      'Write or update the project handoff that loads automatically next session',
    )
    assert.equal(show.description, 'Print the current project handoff')
  })

  await scenario('POST /api/session/:id/command runs /handoff-show execute', async () => {
    const created = await api.request('POST', '/api/session', { directory: dir })
    showSessionID = created?.data?.id
    assert.ok(showSessionID, 'session was not created')
    await api.request('POST', `/api/session/${encodeURIComponent(showSessionID)}/command`, {
      name: 'handoff-show',
      text: '',
    })
    await waitForUserMessage(api, showSessionID, 'handoff-show', (text) =>
      text.includes(`${SHOW_BEGIN}\n${HANDOFF}\n${SHOW_END}`),
    )
  })

  await scenario('POST /api/session/:id/command runs /handoff execute in a fresh session', async () => {
    const created = await api.request('POST', '/api/session', { directory: dir })
    const handoffSessionID = created?.data?.id
    assert.ok(handoffSessionID, 'session was not created')
    assert.notEqual(
      handoffSessionID,
      showSessionID,
      '/handoff must not reuse the /handoff-show session',
    )
    await api.request('POST', `/api/session/${encodeURIComponent(handoffSessionID)}/command`, {
      name: 'handoff',
      text: 'COMMAND-NOTE-XYZ',
    })
    await waitForUserMessage(
      api,
      handoffSessionID,
      'handoff',
      (text) =>
        text.includes("Update this project's handoff file at") &&
        text.includes('COMMAND-NOTE-XYZ') &&
        text.includes('## Next steps') &&
        text.includes('git check-ignore -q .opencode/handoff/CURRENT.md') &&
        !text.includes(SHOW_BEGIN),
    )
  })
} catch (error) {
  failures += 1
  console.log(`setup failed: ${String(error?.message ?? error).split('\n')[0]}`)
} finally {
  killTree(server?.child)
  await fakeModel.close().catch(() => {})
  for (const dir of projects) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
  try {
    rmSync(profile.dir, { recursive: true, force: true })
  } catch {}
}

console.log(failures === 0 ? '\ncommands end-to-end: OK' : `\ncommands end-to-end: ${failures} failure(s)`)
process.exitCode = failures === 0 ? 0 : 1
