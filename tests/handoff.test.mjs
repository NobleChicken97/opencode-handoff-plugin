import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import plugin, { buildHandoffPrompt, buildShowPrompt, SHOW_BEGIN, SHOW_END } from '../dist/index.js'
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_PATH,
  OFF_MARKER,
  findSecrets,
  isDisabled,
  isInside,
  isTracked,
  parseHeadlessCommand,
  parseRecordedCommit,
  readOptions,
  resolveHandoffPath,
  resolveHead,
  scanSecrets,
  stalenessNote,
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
  const state = { hook: null, promptHook: null, commands: [], prompts: [] }
  const ctx = {
    options,
    location: { directory, project: { directory } },
    session: {
      hook: async (name, callback) => {
        if (name === 'context') state.hook = callback
        else if (name === 'prompt') state.promptHook = callback
        else assert.fail(`unexpected hook ${name}`)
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

let gitAvailable = true
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' })
} catch {
  gitAvailable = false
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function initGit(root) {
  git(root, ['init'])
  git(root, ['config', 'user.email', 'handoff-test@example.com'])
  git(root, ['config', 'user.name', 'Handoff Test'])
  git(root, ['config', 'commit.gpgsign', 'false'])
}

async function captureWarnings(fn) {
  const original = console.warn
  const warnings = []
  console.warn = (...args) => {
    warnings.push(args.map(String).join(' '))
  }
  try {
    await fn(warnings)
  } finally {
    console.warn = original
  }
}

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
    assert.equal(disabled.promptHook, null)
    assert.equal(disabled.commands.length, 0)

    const escaped = await load(await project('x'), { path: '../outside.md' })
    assert.equal(escaped.hook, null)
    assert.equal(escaped.promptHook, null)
  })
})

describe('headless prompt hook', () => {
  it('recognizes only literal whole-prompt command forms', () => {
    assert.deepEqual(parseHeadlessCommand('/handoff'), { name: 'handoff', notes: '' })
    assert.deepEqual(parseHeadlessCommand('  /handoff focus on tests \n'), {
      name: 'handoff',
      notes: 'focus on tests',
    })
    assert.deepEqual(parseHeadlessCommand('/handoff-show'), { name: 'handoff-show' })
    assert.deepEqual(parseHeadlessCommand('\n/handoff-show  \n'), { name: 'handoff-show' })
    for (const text of [
      '',
      '/handoff-show extra',
      '/handoff-show\nmore',
      '/handoffish',
      '/handoff-other',
      'please run /handoff',
      'Update this project\'s handoff file at `.opencode/handoff/CURRENT.md`.',
      'Output the project handoff file `.opencode/handoff/CURRENT.md` verbatim.',
    ]) {
      assert.equal(parseHeadlessCommand(text), null, text)
    }
  })

  it('rewrites /handoff notes into the command prompt and preserves attachments', async () => {
    const state = await load(await project())
    const files = [{ name: 'notes.txt' }]
    const agents = [{ name: 'build' }]
    const skills = [{ name: 'test' }]
    const event = {
      sessionID: 's1',
      messageID: 'm1',
      prompt: { text: '  /handoff focus on tests ', files, agents, skills },
      delivery: 'steer',
    }
    await state.promptHook(event)
    assert.match(event.prompt.text, /^Update this project's handoff file at `\.opencode\/handoff\/CURRENT\.md`/)
    assert.match(event.prompt.text, /Extra notes from the owner, if any: focus on tests/)
    assert.match(event.prompt.text, /## Next steps/)
    assert.equal(event.prompt.files, files)
    assert.equal(event.prompt.agents, agents)
    assert.equal(event.prompt.skills, skills)
  })

  it('rewrites /handoff-show exactly with sentinels, or reports no handoff', async () => {
    const present = await load(await project('# Handoff\nlive content'))
    const showEvent = {
      sessionID: 's1',
      prompt: { text: '/handoff-show', files: [{ name: 'keep.md' }] },
      delivery: 'steer',
    }
    await present.promptHook(showEvent)
    assert.ok(showEvent.prompt.text.includes(`${SHOW_BEGIN}\n# Handoff\nlive content\n${SHOW_END}`))
    assert.deepEqual(showEvent.prompt.files, [{ name: 'keep.md' }])

    const absent = await load(await project())
    const missingEvent = { sessionID: 's1', prompt: { text: ' /handoff-show ' }, delivery: 'steer' }
    await absent.promptHook(missingEvent)
    assert.match(missingEvent.prompt.text, /does not exist yet/)
  })

  it('leaves built prompts, mid-text mentions, and other commands untouched', async () => {
    const state = await load(await project('# Handoff\nlive content'))
    for (const text of [
      "Update this project's handoff file at `.opencode/handoff/CURRENT.md`.",
      'Output the project handoff file `.opencode/handoff/CURRENT.md` verbatim.',
      'Why did /handoff not run?',
      '/handoff-show now',
      '/handoff-other',
    ]) {
      const event = { sessionID: 's1', prompt: { text }, delivery: 'steer' }
      await state.promptHook(event)
      assert.equal(event.prompt.text, text)
    }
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

describe('trust features: pure helpers', () => {
  it('uses git only as an argument array and treats non-zero exit as untracked', async () => {
    const calls = []
    const tracked = await isTracked('/tmp/p', '.opencode/handoff/CURRENT.md', async (cwd, args) => {
      calls.push({ cwd, args: [...args] })
      return { code: 0, stdout: '.opencode/handoff/CURRENT.md\n' }
    })
    assert.equal(tracked, true)
    assert.deepEqual(calls, [
      {
        cwd: '/tmp/p',
        args: ['ls-files', '--error-unmatch', '--', '.opencode/handoff/CURRENT.md'],
      },
    ])
    assert.equal(await isTracked('/tmp/p', 'x', async () => ({ code: 1, stdout: '' })), false)
    assert.equal(await isTracked('/tmp/p', 'x', async () => ({ code: null, stdout: '' })), false)
    assert.equal(
      await isTracked('/tmp/p', 'x', async () => {
        throw new Error('git missing')
      }),
      false,
    )
  })

  it('resolves a short HEAD hash only from a valid successful git result', async () => {
    const calls = []
    const head = await resolveHead('/tmp/p', async (cwd, args) => {
      calls.push({ cwd, args: [...args] })
      return { code: 0, stdout: 'abc1234\n' }
    })
    assert.equal(head, 'abc1234')
    assert.deepEqual(calls, [{ cwd: '/tmp/p', args: ['rev-parse', '--short', 'HEAD'] }])
    assert.equal(await resolveHead('/tmp/p', async () => ({ code: 0, stdout: 'ABC1234\n' })), 'abc1234')
    assert.equal(await resolveHead('/tmp/p', async () => ({ code: 128, stdout: '' })), null)
    assert.equal(await resolveHead('/tmp/p', async () => ({ code: 0, stdout: 'not-a-hash' })), null)
    assert.equal(
      await resolveHead('/tmp/p', async () => {
        throw new Error('not a repo')
      }),
      null,
    )
  })

  it('parses a recorded Commit line tolerantly', () => {
    assert.equal(parseRecordedCommit('# Handoff\n## State\nCommit: abc1234\n- done'), 'abc1234')
    assert.equal(parseRecordedCommit('# Handoff\n## State\n- Commit: ABC1234\n'), 'abc1234')
    assert.equal(parseRecordedCommit('- Commit: `abc1234`'), 'abc1234')
    assert.equal(parseRecordedCommit('# Handoff\nCommitment: abc1234'), null)
    assert.equal(parseRecordedCommit('# Handoff\nno commit recorded'), null)
  })

  it('builds a staleness note only when hashes differ', () => {
    assert.equal(stalenessNote('abc1234', 'abc1234'), null)
    assert.equal(stalenessNote('abc1234', 'abc1234567890abcdef'), null)
    assert.equal(stalenessNote('abc1234567890abcdef', 'abc1234'), null)
    assert.equal(stalenessNote(null, 'def5678'), null)
    assert.equal(stalenessNote('abc1234', null), null)
    assert.equal(stalenessNote('', ''), null)
    assert.equal(
      stalenessNote('abc1234', 'def5678'),
      'STALE: written at commit abc1234; HEAD is now def5678 — re-check before trusting the state above.',
    )
  })

  it('places an optional note inside the wrapped handoff before the Source line', () => {
    const wrapped = wrapHandoff('# Handoff\nbody', 'H.md', 5000, 'STALE: note')
    assert.match(wrapped, /body\n\nSTALE: note\n\nSource: H\.md\./)
    assert.equal(
      wrapHandoff('# Handoff\nbody', 'H.md', 5000, null),
      wrapHandoff('# Handoff\nbody', 'H.md', 5000),
    )
  })

  it('tells /handoff which commit hash to record, or that there is none', () => {
    const withHead = buildHandoffPrompt('', '.opencode/handoff/CURRENT.md', 'abc1234')
    assert.match(withHead, /Commit: abc1234/)
    assert.match(withHead, /## State/)
    const withoutHead = buildHandoffPrompt('', '.opencode/handoff/CURRENT.md')
    assert.match(withoutHead, /no commits yet/)
    assert.doesNotMatch(withoutHead, /Commit: [0-9a-f]{4,}/)
  })

  it('flags each documented secret shape with a masked hint only', () => {
    const googleKey = `AIza${'SyA1234567890abcdefghijklmnopqrstuvwxyz'.slice(0, 35)}`
    assert.equal(googleKey.length, 39)
    const cases = [
      ['pem-private-key', ['-----BEGIN', 'RSA', 'PRIVATE KEY-----'].join(' ')],
      ['aws-access-key-id', 'AKIA' + 'IOSFODNN7EXAMPLE'],
      ['aws-access-key-id', 'ASIA' + 'IOSFODNN7EXAMPLE'],
      ['github-token', 'ghp_' + '1234567890abcdefghijklmnopqrstuvwxyz'],
      ['github-token', 'gho_' + '1234567890abcdefghijklmnopqrstuvwxyz'],
      ['github-token', 'ghu_' + '1234567890abcdefghijklmnopqrstuvwxyz'],
      ['github-token', 'ghs_' + '1234567890abcdefghijklmnopqrstuvwxyz'],
      ['github-token', 'ghr_' + '1234567890abcdefghijklmnopqrstuvwxyz'],
      ['github-token', 'github_pat_' + '11ABCDEFG0123456789abcd'],
      ['npm-token', 'npm_' + '1234567890abcdefghijklmnopqrstuvwxyz'],
      ['openai-anthropic-key', 'sk-' + 'proj-abcdefghijklmnopqrstuvwxyz0123456789'],
      ['openai-anthropic-key', 'sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123'],
      ['slack-token', 'xoxb-' + '1234567890-1234567890-abcdefghij'],
      ['google-api-key', googleKey],
      ['jwt', ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'signature1234567890'].join('.')],
    ]
    for (const [kind, sample] of cases) {
      const text = `before\n${sample}\nafter`
      assert.ok(scanSecrets(text).includes(kind), `${kind} should be detected`)
      const findings = findSecrets(text)
      const finding = findings.find((item) => item.kind === kind)
      assert.ok(finding, `${kind} should produce a finding`)
      assert.equal(finding.hint, `${sample.slice(0, 4)}…`)
      const serialized = JSON.stringify(findings)
      assert.ok(!serialized.includes(sample), `${kind} raw value must not leak into findings`)
      assert.ok(!serialized.includes(sample.slice(0, 8)), `${kind} hint must stay masked`)
    }
    assert.deepEqual(scanSecrets('nothing secret here'), [])
  })

  it('does not flag ordinary prose or lookalike words', () => {
    const prose = [
      '# Handoff',
      'Risk-assessment and task-force notes; sk-learn experiments; skill-based routing.',
      'Short lookalikes: ' + ['AKIA' + '1234', 'ghp_' + 'short', 'npm_' + 'short', 'xoxb-' + 'short', 'AIza' + 'Short'].join(', ') + '.',
      'Math: eyJshort.value.here is not a JWT.',
      'Commit: abc1234',
    ].join('\n')
    assert.deepEqual(scanSecrets(prose), [])
    assert.deepEqual(findSecrets(prose), [])
  })
})

describe('tracked skip', () => {
  it('skips and warns once per change when git tracks the handoff', { skip: !gitAvailable }, async () => {
    const root = await project('# Handoff\nTRACKED-BODY\nNext: x')
    initGit(root)
    git(root, ['add', '-f', '.opencode/handoff/CURRENT.md'])
    const state = await load(root)
    const first = request('s1', ['m1'])
    await captureWarnings(async (warnings) => {
      await state.hook(first)
      assert.equal(injected(first).length, 0)
      assert.doesNotMatch(JSON.stringify(first.system), /TRACKED-BODY/)
      assert.equal(warnings.length, 1)
      assert.equal(
        warnings[0],
        '[opencode-handoff] skipped: the handoff file is tracked by git (.opencode/handoff/CURRENT.md); keep it local and gitignored',
      )
      const second = request('s1', ['m1', 'm2'])
      await state.hook(second)
      assert.equal(injected(second).length, 0)
      assert.equal(warnings.length, 1)
    })
  })

  it('still injects an untracked handoff inside a git repository', { skip: !gitAvailable }, async () => {
    const root = await project('# Handoff\nUNTRACKED-BODY')
    initGit(root)
    await writeFile(join(root, '.gitignore'), '.opencode/handoff/\n')
    const state = await load(root)
    const event = request('s1', ['m1'])
    await captureWarnings(async (warnings) => {
      await state.hook(event)
      assert.equal(injected(event).length, 1)
      assert.match(injected(event)[0].text, /UNTRACKED-BODY/)
      assert.equal(warnings.length, 0)
    })
  })

  it('stops injecting on the very next request after git add (no TTL)', { skip: !gitAvailable }, async () => {
    const root = await project('# Handoff\nBECAME-TRACKED-BODY')
    initGit(root)
    const state = await load(root)
    const first = request('s1', ['m1'])
    await state.hook(first)
    assert.equal(injected(first).length, 1)
    assert.match(injected(first)[0].text, /BECAME-TRACKED-BODY/)

    git(root, ['add', '-f', '.opencode/handoff/CURRENT.md'])
    const second = request('s1', ['m1', 'm2'])
    await captureWarnings(async (warnings) => {
      await state.hook(second)
      assert.equal(injected(second).length, 0)
      assert.doesNotMatch(JSON.stringify(second.system), /BECAME-TRACKED-BODY/)
      assert.equal(warnings.length, 1)
      assert.match(warnings[0], /skipped: the handoff file is tracked by git/)
    })
  })

  it('injects in a directory that is not a git repository', async () => {
    const state = await load(await project('# Handoff\nNOT-A-REPO'))
    const event = request('s1', ['m1'])
    await state.hook(event)
    assert.equal(injected(event).length, 1)
    assert.match(injected(event)[0].text, /NOT-A-REPO/)
  })
})

describe('staleness note', () => {
  it('annotates the injected handoff when HEAD moved since the recorded commit', { skip: !gitAvailable }, async () => {
    const root = await project()
    initGit(root)
    await writeFile(join(root, 'README.md'), 'x\n')
    git(root, ['add', 'README.md'])
    git(root, ['commit', '-m', 'first'])
    const first = git(root, ['rev-parse', '--short', 'HEAD'])
    await mkdir(join(root, '.opencode', 'handoff'), { recursive: true })
    await writeFile(
      join(root, '.opencode', 'handoff', 'CURRENT.md'),
      `# Handoff\n## State\n- Commit: ${first}\nState body\n`,
    )
    git(root, ['commit', '--allow-empty', '-m', 'second'])
    const head = git(root, ['rev-parse', '--short', 'HEAD'])
    assert.notEqual(first, head)
    const state = await load(root)
    const event = request('s1', ['m1'])
    await state.hook(event)
    assert.equal(injected(event).length, 1)
    const text = injected(event)[0].text
    assert.ok(
      text.includes(
        `STALE: written at commit ${first}; HEAD is now ${head} — re-check before trusting the state above.`,
      ),
    )
    assert.ok(text.indexOf('STALE:') < text.indexOf('Source:'))
  })

  it('adds no note when the recorded commit matches HEAD', { skip: !gitAvailable }, async () => {
    const root = await project()
    initGit(root)
    await writeFile(join(root, 'README.md'), 'x\n')
    git(root, ['add', 'README.md'])
    git(root, ['commit', '-m', 'first'])
    const head = git(root, ['rev-parse', '--short', 'HEAD'])
    await mkdir(join(root, '.opencode', 'handoff'), { recursive: true })
    await writeFile(
      join(root, '.opencode', 'handoff', 'CURRENT.md'),
      `# Handoff\nCommit: ${head}\nSame state\n`,
    )
    const state = await load(root)
    const event = request('s1', ['m1'])
    await state.hook(event)
    assert.equal(injected(event).length, 1)
    assert.doesNotMatch(injected(event)[0].text, /STALE:/)
    assert.match(injected(event)[0].text, /Same state/)
  })

  it('/handoff records the current HEAD short hash in its prompt', { skip: !gitAvailable }, async () => {
    const root = await project()
    initGit(root)
    await writeFile(join(root, 'README.md'), 'x\n')
    git(root, ['add', 'README.md'])
    git(root, ['commit', '-m', 'first'])
    const head = git(root, ['rev-parse', '--short', 'HEAD'])
    const state = await load(root)
    await state.commands.find((command) => command.name === 'handoff').execute({
      sessionID: 's1',
      prompt: { text: '' },
      delivery: 'steer',
    })
    assert.match(state.prompts[0].text, new RegExp(`Commit: ${head}`))
    assert.match(state.prompts[0].text, /## State/)
  })
})

describe('secret scan hook', () => {
  it('skips injection and warns once without echoing the secret', async () => {
    const secret = 'ghp_' + '1234567890abcdefghijklmnopqrstuvwxyz'
    const state = await load(await project(`# Handoff\nUse ${secret} to call the API.\nSECRET-BODY`))
    const first = request('s1', ['m1'])
    await captureWarnings(async (warnings) => {
      await state.hook(first)
      assert.equal(injected(first).length, 0)
      assert.doesNotMatch(JSON.stringify(first.system), /SECRET-BODY/)
      assert.doesNotMatch(JSON.stringify(first.system), /ghp_/)
      assert.equal(warnings.length, 1)
      assert.match(warnings[0], /skipped: possible secret/)
      assert.match(warnings[0], /github-token: ghp_…/)
      assert.ok(!warnings[0].includes(secret))
      assert.ok(!warnings[0].includes(secret.slice(0, 12)))
      const second = request('s1', ['m1', 'm2'])
      await state.hook(second)
      assert.equal(injected(second).length, 0)
      assert.equal(warnings.length, 1)
    })
  })

  it('skips a handoff with a private key block without throwing', async () => {
    const state = await load(await project('# Handoff\n' + ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\nabc\n'))
    const event = request('s1', ['m1'])
    await captureWarnings(async (warnings) => {
      await state.hook(event)
      assert.equal(injected(event).length, 0)
      assert.equal(warnings.length, 1)
      assert.match(warnings[0], /pem-private-key: ----…/)
      assert.doesNotMatch(warnings[0], /BEGIN PRIVATE KEY/)
    })
  })
})
