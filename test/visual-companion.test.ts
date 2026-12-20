import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { packageRoot } from './helpers.ts'

const scripts = join(packageRoot, 'skills', 'brainstorming', 'scripts')
const helperPath = join(scripts, 'helper.js')
const serverPath = join(scripts, 'server.cjs')
const startScript = join(scripts, 'start-server.sh')
const stopScript = join(scripts, 'stop-server.sh')
const posixOnly = process.platform === 'win32'

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => resolve())
  })
  const address = probe.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve, reject) => {
    probe.close(error => (error === undefined ? resolve() : reject(error)))
  })
  return port
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  message: string,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(message)
    await delay(25)
  }
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
  child.kill('SIGKILL')
  await Promise.race([exited, delay(2000)])
}

describe('visual companion on DSH', () => {
  it('records a custom brainstorm.choice selection without metadata overriding it', async () => {
    const source = await readFile(helperPath, 'utf8')
    const sent: Record<string, unknown>[] = []
    class FakeSocket {
      static readonly OPEN = 1
      readonly readyState = FakeSocket.OPEN
      constructor(_url: string) {}
      send(payload: string): void {
        sent.push(JSON.parse(payload) as Record<string, unknown>)
      }
      close(): void {}
    }
    const window: Record<string, any> = {
      location: { host: 'localhost:7777', reload() {}, replace() {} },
      sessionStorage: { getItem: () => null },
    }
    const document = {
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      body: { appendChild: () => {} },
    }
    const evaluate = new Function(
      'module',
      'window',
      'document',
      'WebSocket',
      'setTimeout',
      'clearTimeout',
      'Date',
      'console',
      source,
    )
    evaluate(
      { exports: {} },
      window,
      document,
      FakeSocket,
      () => 1,
      () => {},
      { now: () => 12345 },
      console,
    )
    window.brainstorm?.choice('top', {
      screen: 'nav-position',
      type: 'other',
      value: 'stale',
      choice: 'stale',
    })
    assert.deepEqual(sent, [{
      type: 'choice',
      value: 'top',
      choice: 'top',
      screen: 'nav-position',
      timestamp: 12345,
    }])
  })

  it('escapes launcher errors as valid JSON', { skip: posixOnly }, () => {
    const arg = 'C:\\Users\\me"quoted"\nnext\t\r\x01\b\f\x1fend'
    const result = spawnSync('bash', [startScript, arg], {
      encoding: 'utf8',
      timeout: 5000,
      env: { ...process.env, MSYSTEM: '', OSTYPE: 'linux-gnu' },
    })
    assert.equal(result.status, 1, result.stderr)
    const parsed = JSON.parse(result.stdout.trim()) as { error?: string }
    assert.equal(parsed.error, `Unknown argument: ${arg}`)

    const missing = spawnSync('bash', [startScript, '--project-dir', '--open'], {
      encoding: 'utf8',
      timeout: 5000,
      env: { ...process.env, MSYSTEM: '', OSTYPE: 'linux-gnu' },
    })
    assert.equal(missing.status, 1, missing.stderr)
    const missingError = JSON.parse(missing.stdout.trim()) as { error?: string }
    assert.match(missingError.error ?? '', /--project-dir/)
  })

  it('survives file read errors and keeps serving the error page', async () => {
    const session = await mkdtemp(join(tmpdir(), 'dsh-companion-safe-'))
    const content = join(session, 'content')
    const state = join(session, 'state')
    await mkdir(content, { recursive: true })
    await mkdir(state, { recursive: true })
    const port = await freePort()
    const token = 'dsh-companion-test-token-0123456789abcdef'
    let stdout = ''
    let stderr = ''
    const child = spawn(process.execPath, [serverPath], {
      env: {
        ...process.env,
        BRAINSTORM_DIR: session,
        BRAINSTORM_PORT: String(port),
        BRAINSTORM_TOKEN: token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    try {
      await waitFor(() => stdout.includes('server-started'), `server did not start: ${stderr}`)
      assert.equal(
        existsSync(join(state, 'server-info')),
        true,
        'startup metadata must exist before readiness is announced',
      )
      const base = `http://127.0.0.1:${port}`
      const headers = { Cookie: `brainstorm-key-${port}=${token}` }

      if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        const locked = join(content, 'locked.html')
        await writeFile(locked, '<h2>Recovered</h2>', { mode: 0o000 })
        try {
          const page = await fetch(`${base}/`, { headers })
          assert.equal(page.status, 500)
          const body = await page.text()
          assert.match(body, /Couldn't load this screen/)
          assert.equal(body.includes(content), false, 'error page must hide local paths')
          assert.equal((await fetch(`${base}/files/locked.html`, { headers })).status, 500)
        } finally {
          await chmod(locked, 0o644)
        }
        const recovered = await fetch(`${base}/`, { headers })
        assert.equal(recovered.status, 200)
        assert.match(await recovered.text(), /Recovered/)
      }

      await rm(content, { recursive: true, force: true })
      const first = await fetch(`${base}/`, { headers })
      assert.equal(first.status, 500)
      assert.match(await first.text(), /WebSocket/)
      assert.equal((await fetch(`${base}/`, { headers })).status, 500)
      await waitFor(
        () => stderr.includes('Request failed: GET /:'),
        `expected request failure on stderr, got: ${stderr}`,
      )
    } finally {
      await stopChild(child)
      await rm(session, { recursive: true, force: true })
    }
  })

  it('stops a real companion and preserves a --project-dir session under /tmp', { skip: posixOnly }, async () => {
    assert.equal(existsSync('/tmp'), true)
    const root = await mkdtemp('/tmp/brainstorm-dsh-test-')
    const project = join(root, 'project')
    await mkdir(project, { recursive: true })
    let stdout = ''
    let stderr = ''
    const child = spawn('bash', [startScript, '--project-dir', project, '--foreground'], {
      env: { ...process.env, MSYSTEM: '', OSTYPE: 'linux-gnu' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    let sessionDir = ''
    try {
      await waitFor(() => stdout.includes('server-started'), `launcher did not report readiness: ${stderr}`)
      const line = stdout.split('\n').find(candidate => candidate.includes('server-started'))
      assert.ok(line)
      const info = JSON.parse(line) as { screen_dir: string; state_dir: string }
      sessionDir = dirname(info.screen_dir)
      assert.equal(info.state_dir, join(sessionDir, 'state'))
      assert.ok(sessionDir.startsWith('/tmp/brainstorm-dsh-test-'))

      const stopped = spawnSync('bash', [stopScript, sessionDir], {
        encoding: 'utf8',
        timeout: 8000,
        env: { ...process.env, MSYSTEM: '', OSTYPE: 'linux-gnu' },
      })
      assert.equal(stopped.status, 0, stopped.stderr)
      assert.match(stopped.stdout, /"status":\s*"stopped"/)
      await waitFor(
        () => (child.exitCode !== null || child.signalCode !== null),
        'foreground launcher did not exit after stop-server.sh',
      )
      assert.equal(existsSync(sessionDir), true, 'persistent project session must survive stopping')
      assert.equal(existsSync(join(sessionDir, 'content')), true)
      assert.equal(existsSync(join(sessionDir, 'state', 'server-info')), false)
      assert.equal(existsSync(join(sessionDir, 'state', 'server-stopped')), true)
      assert.match(await readFile(join(sessionDir, 'state', 'server-stopped'), 'utf8'), /stop-server\.sh/)
    } finally {
      await stopChild(child)
      await rm(root, { recursive: true, force: true })
    }
  })
})
