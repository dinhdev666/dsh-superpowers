import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

/** The reviewed releases the workflow pins, fetched from the action tags. */
const EXPECTED_PINS = new Map([
  ['actions/checkout', { sha: '11d5960a326750d5838078e36cf38b85af677262', version: 'v4.4.0' }],
  ['actions/setup-node', { sha: '49933ea5288caeca8642d1e84afbd3f7d6820020', version: 'v4.4.0' }],
  ['pnpm/action-setup', { sha: 'fc06bc1257f339d1d5d8b3a19a8cae5388b55320', version: 'v4.4.0' }],
])

async function workflow(): Promise<string> {
  return readFile(join(packageRoot, '.github', 'workflows', 'ci.yml'), 'utf8')
}

describe('continuous integration workflow', () => {
  it('pins every action to a reviewed full commit SHA with a version comment', async () => {
    const text = await workflow()
    const uses = [...text.matchAll(/^\s*uses:\s+([^\s@]+)@([^\s#]+)(?:\s+#\s*(\S+))?\s*$/gm)]
    assert.equal(uses.length, 5, 'the workflow must run checkout twice and set up node and pnpm')
    for (const match of uses) {
      const action = match[1] ?? ''
      const ref = match[2] ?? ''
      const comment = match[3] ?? ''
      const expected = EXPECTED_PINS.get(action)
      assert.ok(expected, `unexpected action ${action}`)
      assert.equal(ref, expected.sha, `${action} must pin ${expected.version}`)
      assert.equal(comment, expected.version, `${action} needs a ${expected.version} version comment`)
      assert.match(ref, /^[0-9a-f]{40}$/)
    }
    const counts = new Map<string, number>()
    for (const match of uses) {
      const action = match[1] ?? ''
      counts.set(action, (counts.get(action) ?? 0) + 1)
    }
    assert.equal(counts.get('actions/checkout'), 2)
    assert.equal(counts.get('actions/setup-node'), 2)
    assert.equal(counts.get('pnpm/action-setup'), 1)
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
