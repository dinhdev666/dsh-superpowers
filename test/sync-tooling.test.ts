import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  compareManifest,
  parseManifest,
  serializeManifest
} from '../scripts/lib/generated-manifest.ts'
import { isTextBuffer, walkFiles } from '../scripts/lib/skill-tree.ts'
import {
  compareProvenance,
  inspectUpstream
} from '../scripts/lib/upstream-provenance.ts'
import { TRANSFORMS } from '../scripts/lib/upstream-transforms.ts'

import {
  cleanupTemporaryRoots,
  gitCommitAll,
  makeDestinationFixture,
  makeOverridesFixture,
  makeTempDir,
  makeUpstreamFixture,
  packageRoot,
  parseJsonReport,
  runTool,
  syncScript,
  writeTree
} from './tooling-helpers.ts'

after(cleanupTemporaryRoots)

const overrideFile = 'using-superpowers/references/dsh-tools.md'
const helperFile = 'writing-skills/render-graphs.js'

async function snapshotDirectory(root: string): Promise<Map<string, Buffer>> {
  const files = await walkFiles(root)
  const result = new Map<string, Buffer>()
  for (const file of files) {
    result.set(file.slice(root.length + 1).split('\\').join('/'), await readFile(file))
  }
  return result
}

async function assertNoSyncLeftovers(parent: string, allowLock = false): Promise<void> {
  const entries = await readdir(parent)
  const leftovers = entries.filter(
    name =>
      /^\..*\.sync-(?:tmp|backup)-/.test(name) ||
      (!allowLock && /^\..*\.sync\.lock$/.test(name))
  )
  assert.deepEqual(leftovers, [], `sync leftovers: ${entries.join(', ')}`)
}

describe('content-based file detection', () => {
  it('accepts extensionless and uncommon UTF-8 text, and rejects binary bytes', () => {
    for (const text of ['{"note":"value"}\n', 'key: value\n', 'print("value")\n', 'VALUE\n']) {
      assert.equal(isTextBuffer(Buffer.from(text)), true, text)
    }
    assert.equal(isTextBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])), false)
    assert.equal(isTextBuffer(Buffer.from([0xff, 0xfe, 0x00])), false)
    assert.equal(isTextBuffer(Buffer.from([0x41, 0x00, 0x42])), false)
    assert.equal(isTextBuffer(Buffer.alloc(0)), true)
  })

  it('rejects symbolic links while walking a tree', { skip: process.platform === 'win32' }, async () => {
    const root = await makeTempDir('walk-symlink')
    await writeTree(root, { 'real.txt': 'value\n' })
    await symlink(join(root, 'real.txt'), join(root, 'link.txt'))
    await assert.rejects(walkFiles(root), /symbolic link/i)
  })

  it('rejects special files while walking a tree', async (context) => {
    if (process.platform === 'win32') {
      context.skip('FIFOs are not available on Windows')
      return
    }
    const root = await makeTempDir('walk-special')
    const fifo = join(root, 'pipe')
    const made = spawnSync('mkfifo', [fifo])
    if (made.status !== 0) {
      context.skip('mkfifo is unavailable')
      return
    }
    await assert.rejects(walkFiles(root), /special file/i)
  })
})

describe('sync CLI argument validation', () => {
  it('rejects empty equals-form values for path options', () => {
    for (const option of ['--out=', '--manifest=', '--overrides=', '--package=']) {
      const result = runTool(syncScript, [option])
      assert.equal(result.status, 2, `${option}: ${result.stderr}`)
      assert.match(result.stderr, /needs a value/)
    }
  })
})

describe('sync transforms and atomic destination handling', () => {
  it('processes every UTF-8 file by content and copies true binary bytes unchanged', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const workspace = await makeTempDir('sync-content')
    const dest = join(workspace, 'skills')
    const manifestPath = join(workspace, 'generated-skills.manifest.json')
    const binary = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      Buffer.from('superpowers:brainstorming'),
      Buffer.from([0xff, 0xfe])
    ])
    await writeTree(upstream, {
      'skills/brainstorming/notes.json': '{"note":"superpowers:brainstorming"}\n',
      'skills/brainstorming/config.yaml': 'key: superpowers:brainstorming\n',
      'skills/brainstorming/helper.py': 'print("superpowers:brainstorming")\n',
      'skills/brainstorming/NOTES.TXT': 'superpowers:brainstorming\n',
      'skills/brainstorming/asset.bin': binary
    })

    const result = runTool(syncScript, [
      upstream,
      '--out', dest,
      '--overrides', overrides,
      '--manifest', manifestPath,
      '--json'
    ])
    assert.equal(result.status, 0, result.stderr)
    const report = parseJsonReport(result)
    assert.equal(report.ok, true)
    assert.equal(report.wrote, true)

    assert.equal(await readFile(join(dest, 'brainstorming/notes.json'), 'utf8'), '{"note":"brainstorming"}\n')
    assert.equal(await readFile(join(dest, 'brainstorming/config.yaml'), 'utf8'), 'key: brainstorming\n')
    assert.equal(await readFile(join(dest, 'brainstorming/helper.py'), 'utf8'), 'print("brainstorming")\n')
    assert.equal(await readFile(join(dest, 'brainstorming/NOTES.TXT'), 'utf8'), 'brainstorming\n')
    assert.deepEqual(await readFile(join(dest, 'brainstorming/asset.bin')), binary)

    const manifest = parseManifest(await readFile(manifestPath, 'utf8'))
    assert.equal(manifest.upstream.version, 'v7.1.0')
    assert.match(manifest.files['brainstorming/notes.json'] ?? '', /^[0-9a-f]{64}$/)
    assert.match(manifest.overrides[overrideFile] ?? '', /^[0-9a-f]{64}$/)
    assert.ok(manifest.files[helperFile])
  })

  it('rolls back the previous tree when the staged install is interrupted', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const { parent, dest } = await makeDestinationFixture()
    const before = await snapshotDirectory(dest)
    await mkdir(join(parent, 'skills.sync-tmp'), { recursive: true })
    await writeFile(join(parent, 'skills.sync-tmp', 'sentinel.txt'), 'do not delete\n')

    const result = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides], {
      env: { DSH_SYNC_FAILPOINT: 'after-backup' }
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /injected failure/i)
    assert.deepEqual(await snapshotDirectory(dest), before)
    assert.equal(await readFile(join(parent, 'skills.sync-tmp', 'sentinel.txt'), 'utf8'), 'do not delete\n')
    await assertNoSyncLeftovers(parent)
  })

  it('refuses a concurrent run holding the lock and removes its own lock afterwards', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const { parent, dest } = await makeDestinationFixture()
    const before = await snapshotDirectory(dest)
    const lockPath = join(parent, '.skills.sync.lock')
    await writeFile(lockPath, '{"pid":12345}\n')

    const blocked = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides])
    assert.notEqual(blocked.status, 0)
    assert.match(blocked.stderr, /lock|another sync/i)
    assert.deepEqual(await snapshotDirectory(dest), before)
    assert.equal(existsSync(lockPath), true, 'the lock owned by another run must not be removed')
    await assertNoSyncLeftovers(parent, true)

    await rm(lockPath)
    const success = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides])
    assert.equal(success.status, 0, success.stderr)
    assert.equal(existsSync(lockPath), false)
    await assertNoSyncLeftovers(parent)
  })

  it('cleans staging after an anchor failure and leaves the destination intact', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const { parent, dest } = await makeDestinationFixture()
    const before = await snapshotDirectory(dest)
    await writeFile(join(upstream, 'skills/brainstorming/visual-companion.md'), '# Upstream rewrote this page\n')

    const result = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /anchor missing/i)
    assert.deepEqual(await snapshotDirectory(dest), before)
    await assertNoSyncLeftovers(parent)
  })

  it('reports dry-run changes without writing the destination or manifest', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const { parent, dest } = await makeDestinationFixture()
    const manifestPath = join(parent, 'dry-run-manifest.json')
    await rm(join(dest, helperFile))
    await writeFile(join(dest, 'brainstorming/SKILL.md'), `${await readFile(join(dest, 'brainstorming/SKILL.md'), 'utf8')}\nLocal edit.\n`)
    await writeFile(join(dest, 'brainstorming/local-only.txt'), 'local\n')
    const before = await snapshotDirectory(dest)

    const result = runTool(syncScript, [
      upstream,
      '--out', dest,
      '--overrides', overrides,
      '--manifest', manifestPath,
      '--dry-run',
      '--json'
    ])
    assert.equal(result.status, 0, result.stderr)
    const report = parseJsonReport(result)
    assert.equal(report.ok, true)
    assert.equal(report.wrote, false)
    assert.ok((report.files.added as string[]).includes(helperFile), result.stdout)
    assert.ok((report.files.changed as string[]).includes('brainstorming/SKILL.md'), result.stdout)
    assert.ok((report.files.removed as string[]).includes('brainstorming/local-only.txt'), result.stdout)
    assert.equal(report.transforms.total, TRANSFORMS.length)
    assert.equal(existsSync(manifestPath), false)
    assert.deepEqual(await snapshotDirectory(dest), before)
    await assertNoSyncLeftovers(parent)
  })

  it('rejects a symlinked upstream file and a symlinked override', { skip: process.platform === 'win32' }, async () => {
    const overrides = await makeOverridesFixture()
    const outside = await makeTempDir('outside')
    await writeFile(join(outside, 'secret.txt'), 'outside content\n')
    const upstream = await makeUpstreamFixture()
    await symlink(join(outside, 'secret.txt'), join(upstream, 'skills/brainstorming/leak.txt'))

    const { parent, dest } = await makeDestinationFixture()
    const before = await snapshotDirectory(dest)
    const upstreamResult = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides])
    assert.notEqual(upstreamResult.status, 0)
    assert.match(upstreamResult.stderr, /symbolic link|symlink/i)
    assert.deepEqual(await snapshotDirectory(dest), before)
    await assertNoSyncLeftovers(parent)

    await rm(join(upstream, 'skills/brainstorming/leak.txt'))
    await symlink(outside, join(overrides, 'using-superpowers/references/outside-dir'))
    const overrideResult = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides])
    assert.notEqual(overrideResult.status, 0)
    assert.match(overrideResult.stderr, /symbolic link|symlink/i)
    assert.deepEqual(await snapshotDirectory(dest), before)
    await assertNoSyncLeftovers(parent)
  })

  it('validates staging before swapping and rejects an override that erases a transform', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const { parent, dest } = await makeDestinationFixture()
    const before = await snapshotDirectory(dest)
    await writeTree(overrides, {
      'writing-skills/SKILL.md': '---\nname: writing-skills\ndescription: conflict fixture\n---\n\n# Conflict\n'
    })

    const result = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /conflict|DSH adaptation missing|upstream anchor/i)
    assert.deepEqual(await snapshotDirectory(dest), before)
    await assertNoSyncLeftovers(parent)
  })
})

describe('manifest drift detection', () => {
  it('reports deleted, changed, and extra generated files in verify and sync --check', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const workspace = await makeTempDir('manifest')
    const dest = join(workspace, 'skills')
    const manifestPath = join(workspace, 'generated-skills.manifest.json')
    const synced = runTool(syncScript, [
      upstream,
      '--out', dest,
      '--overrides', overrides,
      '--manifest', manifestPath
    ])
    assert.equal(synced.status, 0, synced.stderr)
    const manifest = parseManifest(await readFile(manifestPath, 'utf8'))
    const originalHelper = await readFile(join(dest, helperFile))

    await rm(join(dest, helperFile))
    const missingVerify = runTool(join(packageRoot, 'scripts/verify-skills.ts'), [
      '--root', dest,
      '--manifest', manifestPath
    ])
    assert.notEqual(missingVerify.status, 0)
    assert.match(missingVerify.stderr, /missing generated file: writing-skills\/render-graphs\.js/)
    const missingCheck = runTool(syncScript, [
      '--check',
      '--out', dest,
      '--overrides', overrides,
      '--manifest', manifestPath
    ])
    assert.notEqual(missingCheck.status, 0)
    assert.match(missingCheck.stderr, /missing generated file: writing-skills\/render-graphs\.js/)

    await writeFile(join(dest, helperFile), originalHelper)
    await writeFile(join(dest, 'brainstorming/SKILL.md'), `${await readFile(join(dest, 'brainstorming/SKILL.md'), 'utf8')}\nEdited generated prose.\n`)
    const changedVerify = runTool(join(packageRoot, 'scripts/verify-skills.ts'), [
      '--root', dest,
      '--manifest', manifestPath
    ])
    assert.notEqual(changedVerify.status, 0)
    assert.match(changedVerify.stderr, /changed generated file: brainstorming\/SKILL\.md/)

    await writeFile(join(dest, 'brainstorming/extra.txt'), 'extra\n')
    const extraCheck = runTool(syncScript, [
      '--check',
      '--out', dest,
      '--overrides', overrides,
      '--manifest', manifestPath
    ])
    assert.notEqual(extraCheck.status, 0)
    assert.match(extraCheck.stderr, /unexpected generated file: brainstorming\/extra\.txt/)

    const actual = await snapshotDirectory(dest)
    const drift = compareManifest(manifest, actual)
    assert.ok(drift.changed.includes('brainstorming/SKILL.md'))
    assert.ok(drift.extra.includes('brainstorming/extra.txt'))
    assert.equal(serializeManifest(manifest), serializeManifest(parseManifest(serializeManifest(manifest))))
  })

  it('reports missing overrides, extra skill directories, missing transforms, and namespaces in --check', async () => {
    const overrides = await makeOverridesFixture()
    const { dest } = await makeDestinationFixture()
    const check = (): { status: number | null; stdout: string; stderr: string } =>
      runTool(syncScript, ['--check', '--out', dest, '--overrides', overrides])
    const target = join(dest, ...overrideFile.split('/'))
    const overrideBytes = await readFile(target)

    await rm(target)
    const missingOverride = check()
    assert.notEqual(missingOverride.status, 0)
    assert.match(missingOverride.stderr, /missing from the tree although port\/overrides ships it/)
    await writeFile(target, overrideBytes)

    await writeTree(dest, { 'extra-skill/SKILL.md': '---\nname: extra-skill\ndescription: extra\n---\n\n# Extra\n' })
    const extraSkill = check()
    assert.notEqual(extraSkill.status, 0)
    assert.match(extraSkill.stderr, /unexpected skill directories: extra-skill/)
    await rm(join(dest, 'extra-skill'), { recursive: true, force: true })

    const transform = TRANSFORMS.find(
      entry => entry.name === 'using-git-worktrees: cleanup stays explicit on DSH'
    )
    assert.ok(transform)
    const worktreeFile = join(dest, 'using-git-worktrees/SKILL.md')
    const worktreeText = await readFile(worktreeFile, 'utf8')
    assert.ok(worktreeText.includes(transform.replace))
    await writeFile(worktreeFile, worktreeText.replace(transform.replace, 'Stale cleanup sentence.'))
    const missingTransform = check()
    assert.notEqual(missingTransform.status, 0)
    assert.match(missingTransform.stderr, /DSH adaptation missing/)
    await writeFile(worktreeFile, worktreeText)

    const brainstormFile = join(dest, 'brainstorming/SKILL.md')
    const brainstormText = await readFile(brainstormFile, 'utf8')
    await writeFile(brainstormFile, `${brainstormText}\nUse superpowers:brainstorming here.\n`)
    const namespace = check()
    assert.notEqual(namespace.status, 0)
    assert.match(namespace.stderr, /namespace prefix survived/)
  })

  it('compares override bytes exactly, including CRLF and a missing final newline', async () => {
    const overrides = await makeOverridesFixture()
    const { parent, dest } = await makeDestinationFixture()
    const target = join(dest, ...overrideFile.split('/'))
    const original = await readFile(target)

    const valid = runTool(syncScript, ['--check', '--out', dest, '--overrides', overrides])
    assert.equal(valid.status, 0, valid.stderr)

    const crlf = Buffer.from(original.toString('utf8').replace(/\n/g, '\r\n'))
    await writeFile(target, crlf)
    const changedCrlf = runTool(syncScript, ['--check', '--out', dest, '--overrides', overrides])
    assert.notEqual(changedCrlf.status, 0)
    assert.match(changedCrlf.stderr, /differs from port\/overrides/)

    const trailing = original.subarray(0, Math.max(0, original.length - 1))
    await writeFile(target, trailing)
    const changedTrailing = runTool(syncScript, ['--check', '--out', dest, '--overrides', overrides])
    assert.notEqual(changedTrailing.status, 0)
    assert.match(changedTrailing.stderr, /differs from port\/overrides/)

    assert.equal(existsSync(parent), true)
  })
})

describe('upstream provenance', () => {
  it('reports version, commit, and dirty state for a Git checkout', async () => {
    const upstream = await makeUpstreamFixture()
    const head = await gitCommitAll(upstream)
    const clean = await inspectUpstream(upstream)
    assert.equal(clean.version, 'v7.1.0')
    assert.equal(clean.isGit, true)
    assert.equal(clean.head, head)
    assert.equal(clean.dirty, false)

    const recorded = { version: 'v7.1.0', commit: head }
    assert.deepEqual(compareProvenance(recorded, clean).issues, [])

    const mismatch = compareProvenance({ version: 'v7.0.0', commit: 'f'.repeat(40) }, clean)
    assert.equal(mismatch.ok, false)
    assert.match(mismatch.issues.join('\n'), /release|version/i)
    assert.match(mismatch.issues.join('\n'), /commit/i)
    assert.ok(mismatch.issues.join('\n').includes(head))

    await writeFile(join(upstream, 'untracked.txt'), 'dirty\n')
    const dirty = await inspectUpstream(upstream)
    assert.equal(dirty.dirty, true)
    assert.ok((dirty.dirtyFiles ?? []).includes('untracked.txt'))
    const dirtyCompare = compareProvenance(recorded, dirty)
    assert.equal(dirtyCompare.ok, false)
    assert.match(dirtyCompare.issues.join('\n'), /dirty/i)
  })

  it('reports a non-Git upstream explicitly', async () => {
    const upstream = await makeUpstreamFixture()
    const checkout = await inspectUpstream(upstream)
    assert.equal(checkout.isGit, false)
    assert.equal(checkout.head, null)
    const comparison = compareProvenance({ version: 'v7.1.0', commit: null }, checkout)
    assert.equal(comparison.ok, true)
    assert.match(comparison.notes.join('\n'), /not a Git checkout/i)
  })

  it('exits non-zero from --check-upstream on a commit mismatch', async () => {
    const upstream = await makeUpstreamFixture()
    const head = await gitCommitAll(upstream)
    const overrides = await makeOverridesFixture()
    const workspace = await makeTempDir('status')
    const packagePath = join(workspace, 'package.json')
    await writeFile(packagePath, `${JSON.stringify({
      dsh: { superpowersUpstream: 'v7.1.0', superpowersUpstreamCommit: head }
    }, null, 2)}\n`)

    const matching = runTool(syncScript, [
      upstream,
      '--check-upstream',
      '--overrides', overrides,
      '--package', packagePath,
      '--json'
    ])
    assert.equal(matching.status, 0, matching.stderr)
    const matchingReport = parseJsonReport(matching)
    assert.equal(matchingReport.ok, true)
    assert.equal(matchingReport.provenance.matches, true)
    assert.equal(matchingReport.upstream.head, head)
    assert.equal(matchingReport.transforms.total, TRANSFORMS.length)

    await writeFile(packagePath, `${JSON.stringify({
      dsh: { superpowersUpstream: 'v7.1.0', superpowersUpstreamCommit: 'f'.repeat(40) }
    }, null, 2)}\n`)
    const mismatching = runTool(syncScript, [
      upstream,
      '--check-upstream',
      '--overrides', overrides,
      '--package', packagePath,
      '--json'
    ])
    assert.notEqual(mismatching.status, 0)
    const mismatchReport = parseJsonReport(mismatching)
    assert.equal(mismatchReport.ok, false)
    assert.match(mismatchReport.provenance.issues.join('\n'), /commit/i)

    await rm(join(workspace, 'package.json'))
    await writeFile(join(upstream, 'dirty.txt'), 'dirty\n')
    await writeFile(packagePath, `${JSON.stringify({
      dsh: { superpowersUpstream: 'v7.1.0', superpowersUpstreamCommit: head }
    }, null, 2)}\n`)
    const dirty = runTool(syncScript, [
      upstream,
      '--check-upstream',
      '--overrides', overrides,
      '--package', packagePath,
      '--json'
    ])
    assert.notEqual(dirty.status, 0)
    assert.match(parseJsonReport(dirty).provenance.issues.join('\n'), /dirty/i)
  })

  it('reports missing anchors in --check-upstream', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const workspace = await makeTempDir('status-anchors')
    const packagePath = join(workspace, 'package.json')
    await writeFile(packagePath, `${JSON.stringify({
      dsh: { superpowersUpstream: 'v7.1.0', superpowersUpstreamCommit: null }
    }, null, 2)}\n`)
    await writeFile(join(upstream, 'skills/brainstorming/visual-companion.md'), '# Rewritten upstream page\n')

    const result = runTool(syncScript, [
      upstream,
      '--check-upstream',
      '--overrides', overrides,
      '--package', packagePath,
      '--json'
    ])
    assert.notEqual(result.status, 0)
    const report = parseJsonReport(result)
    assert.equal(report.ok, false)
    assert.ok((report.anchors.missing as string[]).length > 0, result.stdout)
    assert.ok(report.transforms.anchorsMissing > 0)
  })

  it('warns on a provenance mismatch during sync and can fail under --strict-upstream', async () => {
    const upstream = await makeUpstreamFixture()
    await gitCommitAll(upstream)
    const overrides = await makeOverridesFixture()
    const workspace = await makeTempDir('strict')
    const packagePath = join(workspace, 'package.json')
    await writeFile(packagePath, `${JSON.stringify({
      dsh: { superpowersUpstream: 'v7.1.0', superpowersUpstreamCommit: 'f'.repeat(40) }
    }, null, 2)}\n`)
    const dest = join(workspace, 'skills')

    const warning = runTool(syncScript, [
      upstream,
      '--out', dest,
      '--overrides', overrides,
      '--package', packagePath,
      '--json'
    ])
    assert.equal(warning.status, 0, warning.stderr)
    const warningReport = parseJsonReport(warning)
    assert.equal(warningReport.provenance.matches, false)
    assert.match(warningReport.provenance.issues.join('\n'), /commit/i)

    const destBefore = await snapshotDirectory(dest)
    const strict = runTool(syncScript, [
      upstream,
      '--out', dest,
      '--overrides', overrides,
      '--package', packagePath,
      '--strict-upstream'
    ])
    assert.notEqual(strict.status, 0)
    assert.match(strict.stderr, /commit|provenance/i)
    assert.deepEqual(await snapshotDirectory(dest), destBefore)
  })
})

describe('worktree adaptation', () => {
  it('names DSH enter_worktree and exit_worktree without foreign worktree APIs', async () => {
    const text = await readFile(join(packageRoot, 'skills', 'using-git-worktrees', 'SKILL.md'), 'utf8')
    assert.match(text, /Step 1a[\s\S]*mounts `enter_worktree`[\s\S]*enter_worktree\(\{ name:/)
    assert.match(text, /Work in the new worktree[\s\S]*enter_worktree[\s\S]*exit_worktree\(\)/)
    assert.doesNotMatch(text, /EnterWorktree|create_worktree/)
    assert.doesNotMatch(text, /\/worktree` command|--worktree/)
    assert.doesNotMatch(text, /cleanup automatically/)
  })

  it('keeps the generated manifest current for every shipped file', async () => {
    const manifest = parseManifest(await readFile(join(packageRoot, 'scripts', 'generated-skills.manifest.json'), 'utf8'))
    const actual = await snapshotDirectory(join(packageRoot, 'skills'))
    assert.deepEqual(compareManifest(manifest, actual).missing, [])
    assert.deepEqual(compareManifest(manifest, actual).extra, [])
    assert.deepEqual(compareManifest(manifest, actual).changed, [])
    assert.equal(manifest.overrides[overrideFile] !== undefined, true)
  })

  it('records the new worktree adaptation in the transform catalogue', () => {
    const names = TRANSFORMS.map(transform => transform.name).join('\n')
    assert.match(names, /using-git-worktrees: Step 1a names the DSH enter_worktree tool/)
    assert.match(names, /using-git-worktrees: new worktree guidance names DSH enter_worktree and exit_worktree/)
  })
})

describe('destination safety', () => {
  it('keeps an unrelated same-named staging directory through a successful sync', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const { parent, dest } = await makeDestinationFixture()
    const unrelated = join(parent, 'skills.sync-tmp')
    await mkdir(unrelated, { recursive: true })
    await writeFile(join(unrelated, 'sentinel.txt'), 'keep\n')

    const result = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(await readFile(join(unrelated, 'sentinel.txt'), 'utf8'), 'keep\n')
    assert.equal(existsSync(join(dest, helperFile)), true)
  })

  it('does not write the tree when a lock cannot be acquired', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const { parent, dest } = await makeDestinationFixture()
    await writeFile(join(parent, '.skills.sync.lock'), '{"pid":1}\n')
    const before = await snapshotDirectory(dest)
    const result = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides])
    assert.notEqual(result.status, 0)
    assert.deepEqual(await snapshotDirectory(dest), before)
    assert.equal(existsSync(join(parent, '.skills.sync.lock')), true)
  })

  it('removes a newly created destination parent after a failed run', async () => {
    const upstream = await makeUpstreamFixture()
    const overrides = await makeOverridesFixture()
    const workspace = await makeTempDir('new-parent')
    const parent = join(workspace, 'created-by-sync')
    const dest = join(parent, 'skills')
    const result = runTool(syncScript, [upstream, '--out', dest, '--overrides', overrides], {
      env: { DSH_SYNC_FAILPOINT: 'after-backup' }
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /injected failure/i)
    assert.equal(existsSync(parent), false)
  })
})

describe('generated manifest format', () => {
  it('round-trips sorted keys and reports drift in all three directions', async () => {
    const workspace = await makeTempDir('manifest-format')
    const files = new Map<string, Buffer>([
      ['alpha/SKILL.md', Buffer.from('alpha\n')],
      ['beta/SKILL.md', Buffer.from('beta\n')]
    ])
    const manifest = parseManifest(serializeManifest({
      schemaVersion: 1,
      upstream: { version: 'v1.2.3', commit: 'a'.repeat(40) },
      files: {
        'beta/SKILL.md': '0'.repeat(64),
        'alpha/SKILL.md': '1'.repeat(64)
      },
      overrides: {}
    }))
    assert.deepEqual(Object.keys(manifest.files), ['alpha/SKILL.md', 'beta/SKILL.md'])
    const drift = compareManifest(manifest, files)
    assert.deepEqual(drift.changed.sort(), ['alpha/SKILL.md', 'beta/SKILL.md'])
    assert.deepEqual(drift.missing, [])
    assert.deepEqual(drift.extra, [])
    const withExtra = new Map(files)
    withExtra.set('gamma/SKILL.md', Buffer.from('gamma\n'))
    assert.deepEqual(compareManifest(manifest, withExtra).extra, ['gamma/SKILL.md'])
    const missing = new Map(files)
    missing.delete('alpha/SKILL.md')
    assert.deepEqual(compareManifest(manifest, missing).missing, ['alpha/SKILL.md'])
    await mkdir(workspace, { recursive: true })
    assert.equal(existsSync(workspace), true)
  })
})
