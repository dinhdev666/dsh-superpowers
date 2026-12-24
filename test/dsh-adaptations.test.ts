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
    assert.doesNotMatch(text, /`workflow`|`ralph`/)
  })

  it('maps model, worktree, delete, todo, and instruction behavior accurately', async () => {
    const text = await readSkill('using-superpowers/references/dsh-tools.md')
    assert.match(text, /send_message\(\{ agent: "<name>"/)
    assert.match(text, /`apply_patch`/)
    assert.match(text, /`enter_worktree` \/ `exit_worktree`/)
    assert.match(text, /`todo_write` is optional/)
    assert.match(text, /AGENTS\.md` and `CLAUDE\.md`/)
    assert.match(text, /`agent_preset`/)
    assert.match(text, /`wait_agent`/)
    assert.match(text, /"<writing-skills-skill-dir>\/render-graphs\.js" "<target-skill-dir>"/)
    assert.doesNotMatch(text, /node "<skill-dir>\/render-graphs\.js" "<skill-dir>"/)
    assert.doesNotMatch(text, /There is no `CLAUDE\.md` auto-loading/)
    assert.doesNotMatch(text, /DSH has no shell hooks/)
    assert.doesNotMatch(text, /`workflow`|`ralph`/)
    assert.match(text, /`subagent` \/ `subagent_fork`: fan independent work out/)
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
    assert.match(text, /createdAt/)
    assert.match(text, /agentPreset/)
    assert.match(text, /durable event batch/)
    assert.match(text, /zstdDecompressSync/)
    assert.match(text, /top level/)
  })

  it('resolves diagnosing resource paths for fresh child contexts', async () => {
    const header = await readSkill('diagnosing-superpowers/SKILL.md')
    assert.match(header, /starts in the caller's workspace directory/)
    assert.doesNotMatch(header, /does not inherit this skill\s+directory or its shell cwd/)
    assert.match(
      await readSkill('diagnosing-superpowers/prompts/plan-adherence.md'),
      /`<SKILL_DIR>\/prompts\/analyst-common\.md`/,
    )
    assert.match(
      await readSkill('diagnosing-superpowers/prompts/similar-session.md'),
      /`<SKILL_DIR>\/references\/context-safety\.md`/,
    )
    assert.match(
      await readSkill('diagnosing-superpowers/prompts/analyst-common.md'),
      /`CONTEXT_SAFETY_PATH`/,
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

  it('adapts SDD model selection and waiting to DSH routes and async completion', async () => {
    const skill = await readSkill('subagent-driven-development/SKILL.md')
    assert.match(skill, /list_subagent_models/)
    assert.match(skill, /end your\s+turn/)
    assert.match(skill, /wait_agent/)
    assert.doesNotMatch(skill, /Always specify the model explicitly/)
    assert.doesNotMatch(skill, /use a fast, cheap model|use the cheapest tier|one tier above|most capable available model/)

    for (const path of [
      'subagent-driven-development/task-reviewer-prompt.md',
      'subagent-driven-development/re-review-prompt.md',
    ]) {
      const text = await readSkill(path)
      assert.doesNotMatch(text, /\[MODEL\]/, path)
      assert.match(text, /list_subagent_models/, path)
    }

    const finalReview = await readSkill('subagent-driven-development/references/final-review.md')
    assert.match(finalReview, /returned route/)
    assert.doesNotMatch(finalReview, /most capable available model/)

    const fixLoop = await readSkill('subagent-driven-development/references/fix-loop.md')
    assert.match(fixLoop, /returned route/)
    assert.doesNotMatch(fixLoop, /more capable model/)
  })

  it('keeps worktree and finishing guidance valid in stateless DSH shells', async () => {
    const worktrees = await readSkill('using-git-worktrees/SKILL.md')
    assert.doesNotMatch(worktrees, /cleanup automatically/)
    assert.match(worktrees, /enter_worktree/)

    const finishing = await readSkill('finishing-a-development-branch/SKILL.md')
    assert.match(finishing, /DeepSeek Harness note/)
    assert.match(finishing, /stateless/)
    assert.match(finishing, /WORKTREE_PATH/)
    assert.match(finishing, /exit_worktree/)
  })

  it('tells DSH agents to substitute literal visual companion session paths', async () => {
    const text = await readSkill('brainstorming/visual-companion.md')
    assert.match(text, /<state_dir>/)
    assert.match(text, /not shell\s+environment variables|not exported/)
  })

  it('resolves the systematic-debugging polluter helper from its skill directory', async () => {
    const text = await readSkill('systematic-debugging/root-cause-tracing.md')
    assert.match(text, /bash "<systematic-debugging-skill-dir>\/find-polluter\.sh"/)
    assert.doesNotMatch(text, /bash \.\/find-polluter\.sh/)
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
