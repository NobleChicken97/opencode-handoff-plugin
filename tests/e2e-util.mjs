/**
 * Small shared helpers for the e2e scripts: scenario reporting with explicit
 * skips, an isolated OpenCode home/config for deterministic runs, spawning
 * `opencode`, git helpers, and symlink creation with a Windows/WSL fallback.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Throw from a scenario when the host cannot set up the scenario. */
export class SkipScenario extends Error {}

/**
 * Scenario runner that prints `ok`, `skipped (reason)` or `FAIL` per scenario.
 * A skipped scenario is never reported as ok and does not affect the exit code.
 */
export function createSuite() {
  let passed = 0
  let skipped = 0
  let failures = 0

  function scenario(name, fn) {
    process.stdout.write(`- ${name} ... `)
    return Promise.resolve()
      .then(fn)
      .then(
        () => {
          passed += 1
          console.log('ok')
        },
        (error) => {
          if (error instanceof SkipScenario) {
            skipped += 1
            console.log(`skipped (${String(error.message ?? error)})`)
            return
          }
          failures += 1
          console.log('FAIL')
          console.log(`    ${String(error?.message ?? error).split('\n')[0]}`)
        },
      )
  }

  function finish(label) {
    if (skipped > 0) console.log(`\n${skipped} skipped`)
    console.log(
      failures === 0 ? `\n${label}: OK` : `\n${label}: ${failures} failure(s)`,
    )
    process.exitCode = failures === 0 ? 0 : 1
    return { passed, skipped, failures }
  }

  return { scenario, finish }
}

/** Remove ANSI escape sequences from CLI output. */
export function stripAnsi(text) {
  return String(text ?? '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
}

function quoteForShell(arg) {
  return `"${String(arg).replaceAll('"', '\\"')}"`
}

/**
 * Run `opencode run <args>` asynchronously in `cwd` and resolve with its
 * output. Async so an in-process fake model server can answer requests while
 * OpenCode runs. On Windows opencode is a .cmd shim, so the command goes
 * through the shell with every argument quoted into one command string (which
 * also avoids the DEP0190 warning).
 */
export function runOpenCode(cwd, args, { env, timeout = 300_000 } = {}) {
  const finalArgs = ['run', ...args]
  // PWD must follow cwd: OpenCode resolves its project directory from PWD on
  // POSIX, and a shell-launched process inherits the shell's PWD otherwise.
  const mergedEnv = { ...(env ? { ...process.env, ...env } : process.env), PWD: cwd }
  const stdio = ['ignore', 'pipe', 'pipe']
  return new Promise((resolve, reject) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const child =
      process.platform === 'win32'
        ? spawn(['opencode', ...finalArgs].map(quoteForShell).join(' '), {
            cwd,
            env: mergedEnv,
            stdio,
            shell: true,
          })
        : spawn('opencode', finalArgs, { cwd, env: mergedEnv, stdio })

    const finish = (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (timedOut) {
        reject(
          new Error(
            `opencode timed out after ${timeout}ms: ${stripAnsi(`${stdout}\n${stderr}`).slice(-400)}`,
          ),
        )
        return
      }
      resolve({
        status: code,
        signal,
        stdout,
        stderr,
        output: stripAnsi(`${stdout}\n${stderr}`),
      })
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
        } else {
          child.kill('SIGTERM')
        }
      } catch {}
    }, timeout)

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.once('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', finish)
  })
}

/** Create a throwaway home/config directory so tests ignore the user's config. */
export function makeIsolatedProfile() {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-handoff-profile-'))
  const env = {
    HOME: dir,
    USERPROFILE: dir,
    XDG_CONFIG_HOME: join(dir, '.config'),
    XDG_DATA_HOME: join(dir, '.local', 'share'),
    XDG_CACHE_HOME: join(dir, '.cache'),
    XDG_STATE_HOME: join(dir, '.local', 'state'),
  }
  return { dir, env }
}

/** Run git in `cwd`; throws with stderr on failure and returns stdout. */
export function runGit(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || '').trim()}`)
  }
  return result.stdout
}

/**
 * Create a file symlink or throw SkipScenario when the platform refuses.
 * On Windows without symlink privileges, ask WSL to create the link on the
 * same NTFS path; if WSL is unavailable the scenario is skipped explicitly.
 */
export function makeSymlinkOrSkip(target, link) {
  try {
    symlinkSync(target, link, 'file')
    return
  } catch (error) {
    const reason = error?.code ?? error?.message ?? String(error)
    if (process.platform !== 'win32') {
      throw new SkipScenario(`cannot create symlink (${reason})`)
    }
    const toWsl = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`
    const made = spawnSync('wsl', [
      '-d',
      'Ubuntu',
      '-e',
      'bash',
      '-lc',
      `ln -sf '${toWsl(target)}' '${toWsl(link)}'`,
    ])
    if (made.error || made.status !== 0) {
      throw new SkipScenario(
        `cannot create symlink (${reason}; WSL fallback unavailable)`,
      )
    }
  }
}
