import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

/** Action usage counts the workflow must keep. */
const EXPECTED_ACTIONS = new Map([
  ['actions/checkout', 2],
  ['actions/setup-node', 2],
  ['pnpm/action-setup', 1],
])

async function workflow(): Promise<string> {
  return readFile(join(packageRoot, '.github', 'workflows', 'ci.yml'), 'utf8')
}

describe('continuous integration workflow', () => {
  it('pins every action to a reviewed full commit SHA with a version comment', async () => {
    const text = await workflow()
    const uses = [...text.matchAll(/^\s*uses:\s+([^\s@]+)@([^\s#]+)(?:\s+#\s*(\S+))?\s*$/gm)]
    assert.equal(uses.length, 5, 'the workflow must run checkout twice and set up node and pnpm')
    const pins = new Map<string, { readonly ref: string; readonly comment: string }>()
    const counts = new Map<string, number>()
    for (const match of uses) {
      const action = match[1] ?? ''
      const ref = match[2] ?? ''
      const comment = match[3] ?? ''
      assert.ok(EXPECTED_ACTIONS.has(action), `unexpected action ${action}`)
      assert.match(ref, /^[0-9a-f]{40}$/, `${action} must pin a full commit SHA`)
      assert.match(comment, /^v\d+\.\d+\.\d+$/, `${action} needs a vX.Y.Z version comment`)
      const previous = pins.get(action)
      if (previous === undefined) {
        pins.set(action, { ref, comment })
      } else {
        assert.equal(ref, previous.ref, `${action} must use the same pin in every job`)
        assert.equal(comment, previous.comment, `${action} must use the same version comment in every job`)
      }
      counts.set(action, (counts.get(action) ?? 0) + 1)
    }
    for (const [action, expectedCount] of EXPECTED_ACTIONS) {
      assert.equal(counts.get(action), expectedCount, `${action} usage count changed`)
    }
  })

  it('does not persist checkout credentials in either job', async () => {
    const text = await workflow()
    const steps = [...text.matchAll(/^\s*- name: .*$/gm)]
    const checkouts = steps.filter((step, index) => {
      const start = step.index ?? 0
      const end = steps[index + 1]?.index ?? text.length
      return text.slice(start, end).includes('actions/checkout@')
    })
    assert.equal(checkouts.length, 2)
    for (const checkout of checkouts) {
      const start = checkout.index ?? 0
      const index = steps.indexOf(checkout)
      const end = steps[index + 1]?.index ?? text.length
      const block = text.slice(start, end)
      assert.match(block, /persist-credentials:\s*false/)
    }
  })

  it('gives the commit checker the repository default branch', async () => {
    const text = await workflow()
    assert.match(text, /DEFAULT_BRANCH:\s*\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/)
  })
})
