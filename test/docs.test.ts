import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { TRANSFORMS } from '../scripts/lib/upstream-transforms.ts'
import { walkFiles } from '../scripts/lib/skill-tree.ts'

import { packageRoot } from './helpers.ts'

interface Manifest {
  readonly version: string
  readonly dsh?: {
    readonly superpowersUpstream?: string
    readonly superpowersUpstreamCommit?: string
  }
}

interface TreeMetrics {
  readonly skills: readonly string[]
  readonly upstreamSkills: readonly string[]
  readonly firstPartySkills: readonly string[]
  readonly files: number
  readonly bytes: number
  readonly largestSkill: { readonly name: string; readonly bytes: number }
}

interface SyncReport {
  readonly rewritten: number
  readonly adopted: number
  readonly satisfied: number
  readonly total: number
}

async function readme(): Promise<string> {
  return readFile(join(packageRoot, 'README.md'), 'utf8')
}

async function portReadme(): Promise<string> {
  return readFile(join(packageRoot, 'port', 'README.md'), 'utf8')
}

async function manifest(): Promise<Manifest> {
  return JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as Manifest
}

async function upstreamRecord(): Promise<{ release: string; commit: string }> {
  const pkg = await manifest()
  const release = pkg.dsh?.superpowersUpstream
  const commit = pkg.dsh?.superpowersUpstreamCommit
  assert.ok(release, 'package.json must record dsh.superpowersUpstream')
  assert.ok(commit, 'package.json must record dsh.superpowersUpstreamCommit')
  return { release, commit }
}

/** GitHub's heading slug: lower case, punctuation dropped, spaces to hyphens. */
function slug(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\w\- ]+/g, '').replace(/ /g, '-')
}

function headings(text: string): string[] {
  return [...text.matchAll(/^#{2,4} (.+)$/gm)].map(match => slug(match[1] ?? ''))
}

function inPageAnchors(text: string): string[] {
  return [...text.matchAll(/\]\(#([^)]+)\)/g)].map(match => match[1] ?? '')
}

/** The anchors in the bullet list under `## Contents` only. */
function contentsAnchors(text: string): string[] {
  const section = /^## Contents\n([\s\S]*?)(?=^## )/m.exec(text)
  assert.ok(section, 'README needs a Contents section followed by another level-two section')
  const anchors: string[] = []
  for (const rawLine of (section[1] ?? '').split('\n')) {
    const line = rawLine.trim()
    if (line === '') continue
    const entry = /^- \[[^\]]+\]\(#([^)]+)\)$/.exec(line)
    assert.ok(entry, `Contents line is not an in-page bullet link: ${line}`)
    anchors.push(entry[1] ?? '')
  }
  return anchors
}

function parseCount(value: string | undefined, what: string): number {
  assert.ok(value !== undefined, `documentation is missing ${what}`)
  assert.match(value, /^(?:\d{1,3}(?:,\d{3})*|\d+)$/, `${what} must be a whole number`)
  return Number(value.replaceAll(',', ''))
}

/** Shipped skill directories, with first-party skills read from the override layer. */
async function treeMetrics(): Promise<TreeMetrics> {
  const skillsRoot = join(packageRoot, 'skills')
  const skills = (await readdir(skillsRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()

  const overridesRoot = join(packageRoot, 'port', 'overrides')
  const overrideDirs = (await readdir(overridesRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
  const firstPartySkills: string[] = []
  for (const name of overrideDirs) {
    // An adaptation override replaces files of an upstream skill; a first-party
    // skill is the override directory that carries its own SKILL.md.
    const skillFile = await stat(join(overridesRoot, name, 'SKILL.md')).catch(() => undefined)
    if (skillFile?.isFile()) firstPartySkills.push(name)
  }
  firstPartySkills.sort()
  for (const name of firstPartySkills) {
    assert.ok(skills.includes(name), `first-party skill ${name} is missing from skills/`)
  }
  const firstParty = new Set(firstPartySkills)
  const upstreamSkills = skills.filter(name => !firstParty.has(name))

  const files = await walkFiles(skillsRoot)
  let bytes = 0
  for (const file of files) bytes += (await stat(file)).size

  const sizes = await Promise.all(
    skills.map(async name => ({ name, bytes: (await stat(join(skillsRoot, name, 'SKILL.md'))).size })),
  )
  let largestSkill = sizes[0]
  assert.ok(largestSkill, 'skills/ holds no skill directories')
  for (const entry of sizes) {
    if (entry.bytes > largestSkill.bytes) largestSkill = entry
  }

  return { skills, upstreamSkills, firstPartySkills, files: files.length, bytes, largestSkill }
}

/** The shipped skill names in the README catalog table. */
function readmeSkillNames(text: string): string[] {
  const section = /^### Skills in the catalog\n([\s\S]*?)(?=^#{2,3} )/m.exec(text)
  assert.ok(section, 'README needs a Skills in the catalog subsection')
  const names: string[] = []
  for (const line of (section[1] ?? '').split('\n')) {
    const row = /^\| `([^`]+)` \|/.exec(line)
    if (row?.[1] !== undefined) names.push(row[1])
  }
  return names
}

/** Read a Markdown table under `## Snapshot` into label -> value pairs. */
function snapshotRows(text: string): Map<string, string> {
  const start = text.search(/^## Snapshot$/m)
  assert.ok(start > -1, 'port/README.md needs a Snapshot section')
  const rows = new Map<string, string>()
  for (const rawLine of text.slice(start).split('\n').slice(1)) {
    if (/^## /.test(rawLine)) break
    const match = /^\| ([^|]+?) \| ([^|]+?) \|$/.exec(rawLine.trim())
    if (!match) continue
    const label = (match[1] ?? '').trim()
    const value = (match[2] ?? '').trim()
    if (label === 'Metric' || /^-+$/.test(label)) continue
    rows.set(label, value)
  }
  return rows
}

async function skillSizeLimit(): Promise<number> {
  const script = await readFile(join(packageRoot, 'scripts', 'verify-skills.ts'), 'utf8')
  const match = /const SKILL_SIZE_LIMIT = (\d+)/.exec(script)
  assert.ok(match, 'scripts/verify-skills.ts must declare SKILL_SIZE_LIMIT')
  return Number(match[1])
}

/**
 * Run the sync against the local upstream checkout into a temporary tree, then
 * read the adaptation counts from its report. Only the counts are used; the
 * shipped tree is never touched.
 */
async function syncReport(): Promise<SyncReport> {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-superpowers-docs-'))
  try {
    const output = execFileSync(
      process.execPath,
      [join(packageRoot, 'scripts', 'sync-from-upstream.ts'), '--out', join(workspace, 'skills')],
      { cwd: packageRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const rewritten = /adaptations rewritten from upstream: (\d+)/.exec(output)
    const adopted = /adaptations upstream had already adopted: (\d+)/.exec(output)
    const total = /adaptations satisfied in total: (\d+) of (\d+)/.exec(output)
    assert.ok(rewritten && adopted && total, `could not parse the sync report:\n${output}`)
    return {
      rewritten: Number(rewritten[1]),
      adopted: Number(adopted[1]),
      satisfied: Number(total[1]),
      total: Number(total[2]),
    }
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}

describe('README', () => {
  it('presents the bundle capabilities before its upstream input', async () => {
    const text = await readme()
    const capabilities = text.indexOf('## Capabilities')
    const firstParty = text.indexOf('## First-party work')
    const upstream = text.indexOf('## Upstream input')
    assert.ok(capabilities > -1, 'README needs a Capabilities section')
    assert.ok(firstParty > -1, 'README needs a First-party work section')
    assert.ok(upstream > -1, 'README needs an Upstream input section')
    assert.ok(capabilities < upstream, 'Capabilities comes before the upstream input')
    assert.ok(firstParty < upstream, 'First-party work comes before the upstream input')
    assert.doesNotMatch(text, /^## Upstream sync$/m)
  })

  it('resolves every in-page link', async () => {
    const text = await readme()
    const known = new Set(headings(text))
    for (const anchor of inPageAnchors(text)) {
      assert.ok(known.has(anchor), `README links to a missing heading #${anchor}`)
    }
  })

  it('lists exactly the level-two sections in the contents', async () => {
    const text = await readme()
    const listed = contentsAnchors(text)
    const sections = [...text.matchAll(/^## (.+)$/gm)]
      .map(match => slug(match[1] ?? ''))
      .filter(section => section !== 'contents')
    assert.deepEqual(
      [...listed].sort(),
      sections.sort(),
      'the Contents bullet list must name every level-two section exactly once',
    )
  })

  it('keeps heading slugs unique', async () => {
    const all = headings(await readme())
    assert.equal(new Set(all).size, all.length, 'two headings share a slug')
  })

  it('lists exactly the shipped skills in the catalog table', async () => {
    const text = await readme()
    const metrics = await treeMetrics()
    assert.deepEqual(
      readmeSkillNames(text).sort(),
      [...metrics.skills],
      'the README skill table must list every shipped skill exactly once',
    )
  })

  it('keeps the first-party status and tree counts accurate', async () => {
    const text = await readme()
    const metrics = await treeMetrics()
    const noFirstParty = 'No first-party skill ships yet.'
    if (metrics.firstPartySkills.length === 0) {
      assert.ok(text.includes(noFirstParty), `README must say "${noFirstParty}" while port/overrides adds no skill`)
    } else {
      assert.ok(
        !text.includes(noFirstParty),
        `README still says "${noFirstParty}" although ${metrics.firstPartySkills.join(', ')} ships from port/overrides`,
      )
    }

    const counts = /(\d+) skills in ([\d,]+) files today/.exec(text)
    assert.ok(counts, 'README must state the skill and file totals of the generated tree')
    assert.equal(Number(counts[1]), metrics.skills.length, 'the README skill count is stale')
    assert.equal(parseCount(counts[2], 'README file count'), metrics.files, 'the README file count is stale')

    const rankCount = /one of these (\d+) names/.exec(text)
    assert.ok(rankCount, 'README must state how many packaged names compete with DSH bundled roots')
    assert.equal(Number(rankCount[1]), metrics.skills.length, 'the rank-precedence skill count is stale')
  })

  it('records the upstream release and snapshot commit', async () => {
    const text = await readme()
    const { release, commit } = await upstreamRecord()
    const versions = [...text.matchAll(/obra\/superpowers[^\n]*?\b(v\d+\.\d+\.\d+)/g)].map(match => match[1] ?? '')
    assert.ok(versions.length >= 2, 'README must name the synced release beside obra/superpowers')
    for (const version of versions) {
      assert.equal(version, release, `README names ${version}, but package.json records ${release}`)
    }
    const commits = [...text.matchAll(/commit `([0-9a-f]{7,40})`/g)].map(match => match[1] ?? '')
    assert.ok(commits.length >= 2, 'README must name the snapshot commit twice: overview and upstream section')
    for (const short of commits) {
      assert.ok(commit.startsWith(short), `README names commit ${short}, but package.json records ${commit}`)
    }
    assert.ok(text.includes(`\`${release}\``), `README must record ${release}`)
    assert.ok(text.includes(`\`${commit}\``), `README must record the full snapshot commit`)
  })

  it('matches the SKILL.md size ceiling to the verifier', async () => {
    const text = await readme()
    const limit = await skillSizeLimit()
    const match = /the ([\d,]+)-byte SKILL\.md ceiling/.exec(text)
    assert.ok(match, 'README must state the SKILL.md size ceiling')
    assert.equal(parseCount(match[1], 'README SKILL.md ceiling'), limit, 'the README ceiling is stale')
  })
})

describe('port README', () => {
  it('records the release and snapshot commit from the manifest', async () => {
    const text = (await portReadme()).replace(/\s+/g, ' ')
    const { release, commit } = await upstreamRecord()
    assert.ok(text.includes(`currently **${release}**.`), `port/README.md must record ${release}`)
    assert.ok(text.includes(`currently **${commit}**.`), 'port/README.md must record the snapshot commit')
  })

  it('matches the snapshot table to the shipped tree and manifest', async () => {
    const text = await portReadme()
    const rows = snapshotRows(text)
    const metrics = await treeMetrics()
    const { release, commit } = await upstreamRecord()

    const directories = /^(\d+) upstream, (\d+) first-party$/.exec(rows.get('Skill directories') ?? '')
    assert.ok(directories, 'Skill directories must read "<n> upstream, <n> first-party"')
    assert.equal(Number(directories[1]), metrics.upstreamSkills.length, 'the upstream skill count is stale')
    assert.equal(Number(directories[2]), metrics.firstPartySkills.length, 'the first-party skill count is stale')

    assert.equal(parseCount(rows.get('Files'), 'snapshot Files'), metrics.files, 'the snapshot file count is stale')
    assert.equal(parseCount(rows.get('Total bytes'), 'snapshot Total bytes'), metrics.bytes, 'the snapshot byte count is stale')

    const synced = /^(v\d+\.\d+\.\d+) \+ `dev` ([0-9a-f]{7,40})$/.exec(rows.get('Synced upstream') ?? '')
    assert.ok(synced, 'Synced upstream must read "<release> + `dev` <short-commit>"')
    assert.equal(synced[1], release, 'the snapshot release is stale')
    assert.ok(commit.startsWith(synced[2] ?? ''), 'the snapshot commit is stale')

    const adaptations = /^(\d+) of (\d+) \((\d+) rewritten from upstream text, (\d+) upstream had already adopted\)$/.exec(
      rows.get('Adaptations') ?? '',
    )
    assert.ok(adaptations, 'Adaptations must state the satisfied total and the rewritten/adopted breakdown')
    const active = TRANSFORMS.filter(transform => transform.find !== transform.replace)
    const satisfied = new Set(active.map(transform => transform.name)).size
    assert.equal(Number(adaptations[1]), satisfied, 'the satisfied adaptation count is stale')
    assert.equal(Number(adaptations[2]), TRANSFORMS.length, 'the adaptation catalogue total is stale')
    assert.equal(
      Number(adaptations[3]) + Number(adaptations[4]),
      satisfied,
      'the rewritten and upstream-adopted counts must add up to the satisfied total',
    )
  })

  it('matches the adaptation breakdown to a dry-run sync', async (context) => {
    if (!existsSync(join(packageRoot, 'refers', 'superpowers'))) {
      context.skip('refers/superpowers is absent; the breakdown is measured only against an upstream checkout')
      return
    }
    const rows = snapshotRows(await portReadme())
    const adaptations = /^(\d+) of (\d+) \((\d+) rewritten from upstream text, (\d+) upstream had already adopted\)$/.exec(
      rows.get('Adaptations') ?? '',
    )
    assert.ok(adaptations, 'Adaptations must state the satisfied total and the rewritten/adopted breakdown')
    const report = await syncReport()
    assert.equal(Number(adaptations[1]), report.satisfied, 'the satisfied adaptation count is stale')
    assert.equal(Number(adaptations[2]), report.total, 'the adaptation catalogue total is stale')
    assert.equal(Number(adaptations[3]), report.rewritten, 'the rewritten adaptation count is stale')
    assert.equal(Number(adaptations[4]), report.adopted, 'the upstream-adopted adaptation count is stale')
  })

  it('matches the largest SKILL.md and size ceiling to the tree and verifier', async () => {
    const text = (await portReadme()).replace(/\s+/g, ' ')
    const metrics = await treeMetrics()
    const limit = await skillSizeLimit()
    const match = /The largest `SKILL\.md` is `([^`]+)` at ([\d,]+) bytes, below the ([\d,]+)-byte ceiling/.exec(text)
    assert.ok(match, 'port/README.md must state the largest SKILL.md, its size, and the ceiling')
    assert.equal(match[1], metrics.largestSkill.name, 'the largest SKILL.md name is stale')
    assert.equal(parseCount(match[2], 'largest SKILL.md bytes'), metrics.largestSkill.bytes, 'the largest SKILL.md size is stale')
    assert.equal(parseCount(match[3], 'SKILL.md ceiling'), limit, 'the stated SKILL.md ceiling is stale')
  })
})

describe('AGENTS.md', () => {
  it('records the upstream release and snapshot commit', async () => {
    const text = (await readFile(join(packageRoot, 'AGENTS.md'), 'utf8')).replace(/\s+/g, ' ')
    const { release, commit } = await upstreamRecord()
    assert.ok(
      text.includes(`They are currently \`${release}\` and \`${commit}\``),
      'AGENTS.md must record the manifest upstream release and snapshot commit',
    )
  })
})
