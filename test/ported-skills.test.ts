import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { parseSkillDocument } from '../src/frontmatter.ts'
import { packageRoot } from './helpers.ts'

const PORTED_SKILLS = [
  'ask-matt',
  'code-review',
  'codebase-design',
  'diagnosing-bugs',
  'domain-modeling',
  'grill-me',
  'grill-with-docs',
  'grilling',
  'handoff',
  'implement',
  'implement-spec',
  'improve-codebase-architecture',
  'pr',
  'prototype',
  'research',
  'retro',
  'setup-matt-pocock-skills',
  'tdd',
  'teach',
  'to-questionnaire',
  'to-spec',
  'to-tickets',
  'triage',
  'wait-what',
  'wayfinder',
  'wizard',
  'writing-for-agents',
] as const

const USER_INVOKED = new Set([
  'ask-matt',
  'grill-me',
  'grill-with-docs',
  'handoff',
  'implement',
  'implement-spec',
  'improve-codebase-architecture',
  'retro',
  'setup-matt-pocock-skills',
  'teach',
  'to-questionnaire',
  'to-spec',
  'to-tickets',
  'triage',
  'wait-what',
  'wayfinder',
])

const readSkill = (path: string): Promise<string> =>
  readFile(join(packageRoot, 'skills', path), 'utf8')

describe('ported mattpocock/skills catalog', () => {
  it('ships every promoted skill from the override layer with valid frontmatter', async () => {
    for (const name of PORTED_SKILLS) {
      const override = join(packageRoot, 'port', 'overrides', name, 'SKILL.md')
      const shipped = join(packageRoot, 'skills', name, 'SKILL.md')
      assert.ok((await stat(override)).isFile(), `${name} is missing from port/overrides`)
      const text = await readFile(shipped, 'utf8')
      const parsed = parseSkillDocument(text)
      assert.ok(parsed.ok, `${name}: ${parsed.ok ? '' : parsed.reason}`)
      assert.equal(parsed.frontmatter.name, name)
      assert.equal(parsed.frontmatter.description.length > 0, true)
      assert.equal(
        parsed.frontmatter.invocation.modelInvocable,
        !USER_INVOKED.has(name),
        `${name}: model invocation policy differs from the upstream set`,
      )
      assert.equal(parsed.frontmatter.invocation.userInvocable, true)
    }
  })

  it('keeps DSH-native metadata and drops Codex-only picker files', async () => {
    const handoff = parseSkillDocument(await readSkill('handoff/SKILL.md'))
    assert.ok(handoff.ok)
    assert.equal(handoff.frontmatter.metadata?.['argument-hint'], 'What will the next session be used for?')

    const pr = parseSkillDocument(await readSkill('pr/SKILL.md'))
    assert.ok(pr.ok)
    assert.deepEqual(pr.frontmatter.metadata?.credits, {
      skill: 'show-me',
      author: 'Dex Horthy',
      organisation: 'Humanlayer',
      url: 'https://github.com/humanlayer/skills/blob/main/plugins/show-me/skills/show-me/SKILL.md',
    })

    for (const name of PORTED_SKILLS) {
      await assert.rejects(stat(join(packageRoot, 'skills', name, 'agents')))
      assert.equal((await readdir(join(packageRoot, 'skills', name))).includes('agents'), false)
    }
  })

  it('removes platform-specific skill tool wording from ported content', async () => {
    for (const name of PORTED_SKILLS) {
      const root = join(packageRoot, 'skills', name)
      const pending = [root]
      while (pending.length > 0) {
        const directory = pending.pop() as string
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name)
          if (entry.isDirectory()) pending.push(path)
          else if (/\.(md|sh)$/i.test(entry.name)) {
            const text = await readFile(path, 'utf8')
            assert.doesNotMatch(text, /Skill tool/, path)
            assert.doesNotMatch(text, /AskUserQuestion|TodoWrite/, path)
          }
        }
      }
    }
  })

  it('adapts dispatch, sessions, instructions, and scripts for DSH', async () => {
    assert.match(await readSkill('implement-spec/SKILL.md'), /enter_worktree/)
    assert.match(await readSkill('implement-spec/SKILL.md'), /exit_worktree/)
    assert.match(await readSkill('implement-spec/SKILL.md'), /`subagent`/)
    assert.match(await readSkill('code-review/SKILL.md'), /wait_agent/)
    assert.match(await readSkill('research/SKILL.md'), /subagent_fork/)
    assert.match(await readSkill('wayfinder/SKILL.md'), /never `subagent_fork`/)
    assert.match(await readSkill('codebase-design/DESIGN-IT-TWICE.md'), /subagent_fork/)
    assert.match(await readSkill('grilling/SKILL.md'), /use `subagent`/)
    assert.match(await readSkill('retro/SKILL.md'), /\$DSH_HOME\/sessions/)
    assert.match(await readSkill('retro/SKILL.md'), /zstdDecompressSync/)
    assert.match(await readSkill('setup-matt-pocock-skills/SKILL.md'), /If `AGENTS\.md` exists, edit it\./)
    assert.match(await readSkill('setup-matt-pocock-skills/SKILL.md'), /create `AGENTS\.md`/)
    assert.match(await readSkill('wizard/SKILL.md'), /Git Bash|Git for Windows/)

    const tools = await readSkill('using-superpowers/references/dsh-tools.md')
    assert.match(tools, /disable-model-invocation: true/)
    assert.match(tools, /Grilling stays plain text/)
    assert.match(tools, /Fresh context means `subagent`/)
    assert.match(await readSkill('using-superpowers/SKILL.md'), /disable-model-invocation: true/)
  })
})
