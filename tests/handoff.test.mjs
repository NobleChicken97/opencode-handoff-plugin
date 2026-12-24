import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import plugin, { buildHandoffPrompt, buildShowPrompt, SHOW_BEGIN, SHOW_END } from '../dist/index.js'
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_PATH,
  OFF_MARKER,
  isDisabled,
  isInside,
  readOptions,
  resolveHandoffPath,
  wrapHandoff,
} from '../dist/handoff.js'

const roots = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function project(handoff) {
  const root = await mkdtemp(join(tmpdir(), 'handoff-plugin-'))
  roots.push(root)
  if (handoff !== undefined) {
    await mkdir(join(root, '.opencode', 'handoff'), { recursive: true })
    await writeFile(join(root, '.opencode', 'handoff', 'CURRENT.md'), handoff)
  }
  return root
}

async function load(directory, options = {}) {
  const state = { hook: null, commands: [], prompts: [] }
  const ctx = {
    options,
    location: { directory, project: { directory } },
    session: {
      hook: async (name, callback) => {
        assert.equal(name, 'context')
        state.hook = callback
        return { dispose: async () => {} }
      },
      prompt: async (input) => {
        state.prompts.push(input)
      },
    },
    command: {
      transform: async (callback) => {
        callback({
          add: (definition) => state.commands.push(definition),
        })
        return { dispose: async () => {} }
      },
    },
  }
  await plugin.setup(ctx)
  return state
}

function request(sessionID, ids) {
  return {
    sessionID,
    agent: 'build',
    model: { providerID: 'p', modelID: 'm' },
    system: [],
    messages: ids.map((id) => ({ info: { id } })),
    options: {},
    tools: {},
  }
}

const injected = (event) => event.system.filter((part) => part.text?.includes('PROJECT HANDOFF'))

describe('pure helpers', () => {
  it('reads options with safe defaults', () => {
    assert.deepEqual(readOptions(undefined), {
      path: DEFAULT_PATH,
      maxChars: DEFAULT_MAX_CHARS,
      disabled: false,
    })
    assert.deepEqual(readOptions({ path: 'docs/HANDOFF.md', maxChars: 1200, disabled: true }), {
      path: 'docs/HANDOFF.md',
      maxChars: 1200,
      disabled: true,
    })
    assert.deepEqual(readOptions({ path: '  ', maxChars: -5 }), {
      path: DEFAULT_PATH,
      maxChars: DEFAULT_MAX_CHARS,
      disabled: false,
    })
  })

  it('keeps the handoff path inside the project', () => {
    const root = '/tmp/project'
    assert.equal(resolveHandoffPath(root, '.opencode/handoff/CURRENT.md'), '/tmp/project/.opencode/handoff/CURRENT.md')
    assert.equal(resolveHandoffPath(root, '../other/HANDOFF.md'), null)
    assert.equal(resolveHandoffPath(root, '/etc/passwd'), null)
    assert.equal(resolveHandoffPath(root, '.'), null)
  })

  it('wraps the handoff as labelled project state and caps it from the middle', () => {
    const wrapped = wrapHandoff('# Handoff\nnext step', 'H.md', 5000)
    assert.match(wrapped, /^PROJECT HANDOFF - auto-loaded for this project only\./)
    assert.match(wrapped, /Source: H\.md\. Update it with \/handoff\./)
    const capped = wrapHandoff(`HEAD ${'x'.repeat(600)} TAIL-DO-NOT`, 'H.md', 200)
    assert.match(capped, /characters omitted; read H\.md/)
    assert.match(capped, /HEAD/)
    // The tail, where "Do not" warnings live, must survive truncation.
    assert.match(capped, /TAIL-DO-NOT/)
  })

  it('treats the off marker as a directive only on the first non-empty line', () => {
    assert.equal(isDisabled(`${OFF_MARKER}\n# Handoff\nhidden`), true)
    assert.equal(isDisabled(`\n\n${OFF_MARKER}\n# Handoff`), true)
    assert.equal(isDisabled(`# Handoff\nNote: this file mentions ${OFF_MARKER} in prose.`), false)
    const hash = resolveHandoffPath('/tmp/p', '.opencode/handoff/CURRENT.md')
    assert.equal(hash, '/tmp/p/.opencode/handoff/CURRENT.md')
  })

  it('checks containment on resolved paths', () => {
    assert.equal(isInside('/tmp/project', '/tmp/project/.opencode/handoff/CURRENT.md'), true)
    assert.equal(isInside('/tmp/project', '/tmp/project-secret/file'), false)
    assert.equal(isInside('/tmp/project', '/etc/passwd'), false)
  })
})

describe('context hook', () => {
  it('injects on every request, so tool continuations keep the handoff', async () => {
    const state = await load(await project('# Handoff\nNext: run the tests.'))
    const first = request('s1', ['m1'])
    await state.hook(first)
    assert.equal(injected(first).length, 1)
    assert.match(injected(first)[0].text, /Next: run the tests\./)

    // A later request in the same session (e.g. after a tool result) builds a
    // fresh system array: the handoff must be added again.
    const second = request('s1', ['m1', 'm2'])
    await state.hook(second)
    assert.equal(injected(second).length, 1)
  })

  it('injects again after a compaction replaced the history', async () => {
    const state = await load(await project('# Handoff\nState: mid-flight.'))
    await state.hook(request('s1', ['m1']))
    const compacted = request('s1', ['summary-1'])
    await state.hook(compacted)
    assert.equal(injected(compacted).length, 1)
  })

  it('injects again when the file changes', async () => {
    const root = await project('# Handoff\nold')
    const state = await load(root)
    await state.hook(request('s1', ['m1']))
    await writeFile(join(root, '.opencode', 'handoff', 'CURRENT.md'), '# Handoff\nnew state')
    const after = request('s1', ['m1', 'm2'])
    await state.hook(after)
    assert.equal(injected(after).length, 1)
    assert.match(injected(after)[0].text, /new state/)
  })

  it('injects for a subagent session independently of its parent', async () => {
    const state = await load(await project('# Handoff\nshared state'))
    const parent = request('s1', ['m1'])
    const child = request('s2', ['c1'])
    await state.hook(parent)
    await state.hook(child)
    assert.equal(injected(parent).length, 1)
    assert.equal(injected(child).length, 1)
  })

  it('does nothing without a file, with an empty file, or with the off directive', async () => {
    for (const content of [undefined, '  \n', `${OFF_MARKER}\n# Handoff\n`]) {
      const state = await load(await project(content))
      const event = request('s1', ['m1'])
      await state.hook(event)
      assert.equal(injected(event).length, 0)
    }
  })

  it('still injects a handoff that merely mentions the off marker in prose', async () => {
    const state = await load(
      await project(`# Handoff\nNote: add ${OFF_MARKER} at the top to pause this.`),
    )
    const event = request('s1', ['m1'])
    await state.hook(event)
    assert.equal(injected(event).length, 1)
  })

  it('refuses a handoff that is a symlink outside the project', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'handoff-outside-'))
    roots.push(outside)
    const secret = join(outside, 'secret.md')
    await writeFile(secret, '# Handoff\nOUTSIDE SECRET')
    const root = await project()
    await mkdir(join(root, '.opencode', 'handoff'), { recursive: true })
    await symlink(secret, join(root, '.opencode', 'handoff', 'CURRENT.md'))
    const state = await load(root)
    const event = request('s1', ['m1'])
    await state.hook(event)
    assert.equal(injected(event).length, 0)
    assert.doesNotMatch(JSON.stringify(event.system), /OUTSIDE SECRET/)
  })

  it('never reads another project', async () => {
    const mine = await project('# Handoff\nmine')
    await project('# Handoff\nother project secret')
    const state = await load(mine)
    const event = request('s1', ['m1'])
    await state.hook(event)
    assert.equal(injected(event).length, 1)
    assert.doesNotMatch(injected(event)[0].text, /other project secret/)
  })

  it('registers nothing when disabled or given a path outside the project', async () => {
    const disabled = await load(await project('x'), { disabled: true })
    assert.equal(disabled.hook, null)
    assert.equal(disabled.commands.length, 0)

    const escaped = await load(await project('x'), { path: '../outside.md' })
    assert.equal(escaped.hook, null)
  })
})

describe('commands', () => {
  it('registers /handoff and /handoff-show', async () => {
    const state = await load(await project('# Handoff\ncurrent'))
    assert.deepEqual(
      state.commands.map((command) => command.name),
      ['handoff', 'handoff-show'],
    )
  })

  it('/handoff forwards the owner notes inside the write instructions', async () => {
    const state = await load(await project())
    const handoff = state.commands.find((command) => command.name === 'handoff')
    await handoff.execute({
      sessionID: 's1',
      prompt: { text: 'focus on the deploy step' },
      delivery: 'steer',
    })
    assert.equal(state.prompts.length, 1)
    assert.equal(state.prompts[0].sessionID, 's1')
    assert.equal(state.prompts[0].delivery, 'steer')
    assert.match(state.prompts[0].text, /focus on the deploy step/)
    assert.match(state.prompts[0].text, /## Next steps/)
    // The command checks the ignore rule before writing the handoff.
    assert.match(state.prompts[0].text, /git check-ignore -q \.opencode\/handoff\/CURRENT\.md/)
    assert.match(state.prompts[0].text, /add `\.opencode\/handoff\/` to `\.gitignore`/)
    assert.match(buildHandoffPrompt('', '.opencode/handoff/CURRENT.md'), /\(none\)/)
    assert.match(buildHandoffPrompt('', 'docs/notes/HANDOFF.md'), /add `docs\/notes\/`/)
  })

  it('/handoff-show embeds the current file, or says there is none', async () => {
    const present = await load(await project('# Handoff\nlive content'))
    await present.commands.find((command) => command.name === 'handoff-show').execute({
      sessionID: 's1',
      prompt: { text: '' },
      delivery: 'steer',
    })
    assert.match(present.prompts[0].text, /live content/)
    assert.ok(present.prompts[0].text.includes(`${SHOW_BEGIN}\n# Handoff\nlive content\n${SHOW_END}`))

    const absent = await load(await project())
    await absent.commands.find((command) => command.name === 'handoff-show').execute({
      sessionID: 's1',
      prompt: { text: '' },
      delivery: 'steer',
    })
    assert.match(absent.prompts[0].text, /does not exist yet/)
    assert.match(buildShowPrompt('H.md', null), /no handoff/)
  })

  it('/handoff-show output is bounded by sentinel lines', () => {
    const text = buildShowPrompt('notes/H.md', '# Handoff\nbody\n')
    assert.ok(text.includes(`${SHOW_BEGIN}\n# Handoff\nbody\n\n${SHOW_END}`))
    assert.match(text, /notes\/H\.md/)
    assert.doesNotMatch(text, /code block/)
  })
})
