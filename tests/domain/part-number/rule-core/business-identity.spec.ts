import { it, expect } from 'vitest'
import { buildSync } from 'esbuild'
import { createHash } from 'node:crypto'
import {
  BUSINESS_RULE_IDENTITIES,
  semanticRuleFingerprint
} from '@/domain/part-number/rule-core/business-identities'
import { existingRuleInventory } from '@/domain/part-number/rule-core/business-parser'
import { GR_AG_CONTENT_HASH, GR_AG_RULE_VERSION } from '@/domain/part-number/rule-core/gr-ag'

const nodeSha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

it('registers all 30 manufacturer rules with pure runtime closures and deterministic semantic fingerprints', () => {
  expect(Object.keys(BUSINESS_RULE_IDENTITIES).sort()).toEqual(
    existingRuleInventory.map((r) => r.ruleId).sort()
  )
  const sources = new Set(Object.values(BUSINESS_RULE_IDENTITIES).map((i) => i.sourceModule))
  for (const source of sources) {
    const build = buildSync({
      entryPoints: [source],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
      metafile: true,
      logLevel: 'silent'
    })
    const names = Object.keys(build.metafile!.inputs).sort()
    expect(names).not.toContain('src/data/part-number/parser.ts')
    expect(
      names.some((p) => p.endsWith('candidate-evaluator.ts') || p.includes('/catalog-v1/'))
    ).toBe(false)
  }
  const hashes = new Set<string>()
  for (const [ruleId, identity] of Object.entries(BUSINESS_RULE_IDENTITIES)) {
    expect(identity.ruleVersion).toMatch(/^\d+(?:\.\d+)*$/)
    expect(identity.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(identity.contentHash).toBe(nodeSha256(`derate.rule/v1:${ruleId}@${identity.ruleVersion}`))
    hashes.add(identity.contentHash)
  }
  expect(hashes.size).toBe(Object.keys(BUSINESS_RULE_IDENTITIES).length)
})

it('changes semantic fingerprint when ruleVersion advances and stays independent of formatting', () => {
  const v1 = semanticRuleFingerprint('tdk-vls', '1')
  const v2 = semanticRuleFingerprint('tdk-vls', '2')
  expect(v1).toMatch(/^[0-9a-f]{64}$/)
  expect(v2).toMatch(/^[0-9a-f]{64}$/)
  expect(v1).not.toBe(v2)
  expect(v1).toBe(nodeSha256('derate.rule/v1:tdk-vls@1'))
  expect(v2).toBe(nodeSha256('derate.rule/v1:tdk-vls@2'))
})

it('binds the GR/AG generator to pure runtime assets and explicit version fingerprint', () => {
  const source = 'src/domain/part-number/rule-core/gr-ag.ts'
  const build = buildSync({
    entryPoints: [source],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    metafile: true,
    logLevel: 'silent'
  })
  const names = Object.keys(build.metafile!.inputs).sort()
  expect(names).not.toContain('src/data/part-number/parser.ts')
  expect(names.some((p) => p.endsWith('/generation.ts') || p.includes('/catalog-v1/'))).toBe(false)
  expect(GR_AG_CONTENT_HASH).toBe(nodeSha256(`derate.rule/v1:giantohm.gr-ag@${GR_AG_RULE_VERSION}`))
})
