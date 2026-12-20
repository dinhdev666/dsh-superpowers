import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { apply } from '../src/index.ts'
import { createSkillProvider, WATCH_DEBOUNCE_MS } from '../src/provider.ts'
import type {
  PromptSection,
  SkillProvider,
  SkillProviderControl,
  SkillProviderRegistry,
  SystemPromptRegistry,
} from '../src/types.ts'

import { listCandidates } from './helpers.ts'

const WATCH_TIMEOUT_MS = 4000

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + WATCH_TIMEOUT_MS
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

async function delay(milliseconds: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, milliseconds))
}

async function writeSkill(root: string, name: string, body: string): Promise<void> {
  const directory = join(root, name)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name} fixture\n---\n\n${body}\n`,
    'utf8',
  )
}

interface FakeRegistry extends SkillProviderRegistry {
  provider: SkillProvider | undefined
  control: SkillProviderControl | undefined
  invalidations: number
  dispose: () => void
}

function fakeRegistry(): FakeRegistry {
  const lifecycle = new AbortController()
  const registry: FakeRegistry = {
    provider: undefined,
    control: undefined,
    invalidations: 0,
    dispose() {
      lifecycle.abort()
    },
    registerProvider(create: (control: SkillProviderControl) => SkillProvider) {
      const control: SkillProviderControl = {
        signal: lifecycle.signal,
        invalidate: () => {
          registry.invalidations += 1
        },
      }
      registry.control = control
      registry.provider = create(control)
      return () => {
        lifecycle.abort()
      }
    },
  }
  return registry
}

interface FakeSystemPrompt extends SystemPromptRegistry {
  sections: PromptSection[]
}

function fakeSystemPrompt(): FakeSystemPrompt {
  const sections: PromptSection[] = []
  return {
    sections,
    section(definition: PromptSection) {
      sections.push(definition)
      return () => {}
    },
  }
}

describe('watching a mutable skill root', () => {
  it('leaves watching off by default', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-no-watch-'))
    try {
      await writeSkill(root, 'alpha-skill', '# Alpha')
      const lifecycle = new AbortController()
      let invalidations = 0
      createSkillProvider({
        root,
        control: {
          signal: lifecycle.signal,
          invalidate: () => {
            invalidations += 1
          },
        },
      })
      await writeSkill(root, 'beta-skill', '# Beta')
      await delay(WATCH_DEBOUNCE_MS * 3)
      assert.equal(invalidations, 0)
      lifecycle.abort()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('debounces changes, invalidates the catalog and bootstrap, and stops on abort', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-watch-'))
    try {
      await writeSkill(root, 'alpha-skill', '# Alpha')
      const lifecycle = new AbortController()
      let invalidations = 0
      let bootstrapInvalidations = 0
      const debounceMs = 500
      const provider = createSkillProvider({
        root,
        watch: true,
        watchDebounceMs: debounceMs,
        control: {
          signal: lifecycle.signal,
          invalidate: () => {
            invalidations += 1
          },
        },
        onInvalidate: () => {
          bootstrapInvalidations += 1
        },
      })
      await delay(50)

      await writeSkill(root, 'beta-skill', '# Beta')
      await waitFor(
        () => invalidations >= 1 && bootstrapInvalidations >= 1,
        'the watcher to invalidate the catalog and bootstrap',
      )
      assert.deepEqual(
        (await listCandidates(provider)).map(candidate => candidate.name),
        ['alpha-skill', 'beta-skill'],
      )

      const afterFirstBurst = invalidations
      await Promise.all([
        writeSkill(root, 'alpha-skill', '# Alpha edited'),
        writeSkill(root, 'beta-skill', '# Beta edited'),
      ])
      await waitFor(() => invalidations > afterFirstBurst, 'the edit to invalidate the catalog')
      await delay(debounceMs + 100)
      assert.equal(
        invalidations,
        afterFirstBurst + 1,
        'a burst of changes inside the debounce window invalidates once',
      )

      lifecycle.abort()
      const afterAbort = invalidations
      await writeSkill(root, 'gamma-skill', '# Gamma')
      await delay(debounceMs + 150)
      assert.equal(invalidations, afterAbort, 'the watcher must close when its signal aborts')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('invalidates the registered bootstrap cache on edit and stops after plugin disposal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-watch-plugin-'))
    try {
      await writeSkill(root, 'using-superpowers', 'FIRST_BOOTSTRAP_BODY')
      const skills = fakeRegistry()
      const systemPrompt = fakeSystemPrompt()
      apply({ skills, systemPrompt }, { skillsDir: root, watch: true })
      await delay(50)
      const section = systemPrompt.sections[0]
      assert.ok(section)
      const text = section.text as (context: object) => string
      assert.match(text({}), /FIRST_BOOTSTRAP_BODY/)

      await writeSkill(root, 'using-superpowers', 'SECOND_BOOTSTRAP_BODY')
      await waitFor(() => skills.invalidations >= 1, 'the plugin watcher to invalidate')
      assert.match(text({}), /SECOND_BOOTSTRAP_BODY/)

      skills.dispose()
      const afterDisposal = skills.invalidations
      await writeSkill(root, 'using-superpowers', 'THIRD_BOOTSTRAP_BODY')
      await delay(WATCH_DEBOUNCE_MS * 3)
      assert.equal(skills.invalidations, afterDisposal, 'disposal aborts the watcher signal')
      assert.match(text({}), /SECOND_BOOTSTRAP_BODY/, 'a disposed watcher no longer clears the cache')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
