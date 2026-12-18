import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

const readSkill = (path: string): Promise<string> =>
  readFile(join(packageRoot, 'skills', path), 'utf8')

describe('DSH skill adaptations', () => {
  it('keeps the upstream subagent stop gate for explicit worker loads', async () => {
    const text = await readSkill('using-superpowers/SKILL.md')
    assert.match(text, /<SUBAGENT-STOP>[\s\S]*ignore this skill[\s\S]*<\/SUBAGENT-STOP>/)
  })

  it('maps model, worktree, delete, todo, and instruction behavior accurately', async () => {
    const text = await readSkill('using-superpowers/references/dsh-tools.md')
    assert.match(text, /send_message\(\{ agent: "<name>"/)
    assert.match(text, /`apply_patch`/)
    assert.match(text, /`enter_worktree` \/ `exit_worktree`/)
    assert.match(text, /`todo_write` is optional/)
    assert.match(text, /AGENTS\.md` and `CLAUDE\.md`/)
    assert.doesNotMatch(text, /There is no `CLAUDE\.md` auto-loading/)
    assert.doesNotMatch(text, /DSH has no shell hooks/)
  })

  it('starts the visual companion through its real launcher', async () => {
    const text = await readSkill('brainstorming/visual-companion.md')
    assert.match(text, /start-server\.sh/)
    assert.match(text, /run_in_background: true/)
    assert.doesNotMatch(text, /node scripts\/server\.cjs --project-dir/)
  })

  it('finds bare-UUID child transcripts and reads the top-level header', async () => {
    const text = await readSkill('diagnosing-superpowers/references/session-discovery.md')
    assert.match(text, /bare `<uuid>`/)
    assert.match(text, /origin: "subagent"/)
    assert.match(text, /top level/)
  })

  it('resolves diagnosing resource paths for fresh child contexts', async () => {
    assert.match(
      await readSkill('diagnosing-superpowers/prompts/plan-adherence.md'),
      /`<SKILL_DIR>\/prompts\/analyst-common\.md`/,
    )
    assert.match(
      await readSkill('diagnosing-superpowers/prompts/scrub.md'),
      /`<SKILL_DIR>\/references\/redaction-policy\.md`/,
    )
    assert.match(
      await readSkill('diagnosing-superpowers/templates/case.md'),
      /CONTEXT_SAFETY_PATH/,
    )
    assert.match(
      await readSkill('diagnosing-superpowers/references/github-issues.md'),
      /dinhdev666\/dsh-superpowers/,
    )
  })

  it('honors the human partner choice of inline execution', async () => {
    const text = await readSkill('executing-plans/SKILL.md')
    assert.doesNotMatch(text, /prefer subagent-driven-development; run the plan here/)
    assert.match(text, /Honor that choice/)
  })

  it('translates subagent templates to DSH dispatch parameters', async () => {
    for (const path of [
      'requesting-code-review/code-reviewer.md',
      'subagent-driven-development/implementer-prompt.md',
      'subagent-driven-development/task-reviewer-prompt.md',
      'subagent-driven-development/re-review-prompt.md',
      'dispatching-parallel-agents/SKILL.md',
    ]) {
      const text = await readSkill(path)
      assert.doesNotMatch(text, /Subagent \(general-purpose\)/, path)
      assert.match(text, /DSH: no agent type/, path)
    }
    const skill = await readSkill('subagent-driven-development/SKILL.md')
    assert.doesNotMatch(skill, /Always specify the model explicitly/)
    assert.match(skill, /list_subagent_models/)
    assert.match(skill, /A bare `model` is invalid/)
  })

  it('keeps writing-skills helper and verification commands runnable here', async () => {
    const discovery = await readSkill('writing-skills/references/discovery.md')
    assert.doesNotMatch(discovery, /bash tests\/skill-size\/test-skill-size\.sh/)
    assert.match(discovery, /pnpm run verify/)

    const flowcharts = await readSkill('writing-skills/references/flowcharts.md')
    assert.match(flowcharts, /<writing-skills-skill-dir>\/render-graphs\.js/)

    const bestPractices = await readSkill('writing-skills/references/anthropic-best-practices.md')
    assert.match(bestPractices, /upstream Anthropic guidance, not DSH/)
  })
})
