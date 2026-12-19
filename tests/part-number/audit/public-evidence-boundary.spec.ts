import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { EXTERNAL_EVIDENCE_SHA256, EXTERNAL_REPLAY_SHA256 } from '../../../tools/part-number-series-import/evidence-paths'

it('does not ship private historical originals alongside the synthetic public fixtures', () => {
  const archivedFixtures = Object.keys(EXTERNAL_EVIDENCE_SHA256)
    .filter(name => name.startsWith('tests/fixtures/part-number/'))
  expect(archivedFixtures).toHaveLength(8)
  expect(archivedFixtures.filter(name => existsSync(resolve(name)))).toEqual([])
})

it('keeps private evidence and replay manifests outside the public checkout', () => {
  const replayFiles = Object.keys(EXTERNAL_REPLAY_SHA256)
  expect(replayFiles).toHaveLength(27)
  expect(replayFiles.filter(name => existsSync(resolve(name)))).toEqual([])
  expect(existsSync(resolve('docs/maintenance/evidence'))).toBe(false)
})
