import { it, expect } from 'vitest'
import { buildSync } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { BUSINESS_RULE_IDENTITIES } from '@/domain/part-number/rule-core/business-identities'
import { existingRuleInventory } from '@/domain/part-number/rule-core/business-parser'
import { GR_AG_CONTENT_HASH } from '@/domain/part-number/rule-core/gr-ag'

it('binds all 30 manufacturer rules to their pure runtime asset closure without an old parser dependency', () => {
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
    const hash = createHash('sha256')
    for (const name of names)
      hash.update(name + '\0' + readFileSync(name, 'utf8').replace(/\r\n/g, '\n') + '\0')
    const expected = hash.digest('hex')
    for (const identity of Object.values(BUSINESS_RULE_IDENTITIES).filter(
      (i) => i.sourceModule === source
    ))
      expect(identity.contentHash).toBe(expected)
  }
})

it('binds the GR/AG generator to its actual pure encoding and package assets', () => {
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
  const hash = createHash('sha256')
  for (const name of names)
    hash.update(
      name +
        '\0' +
        readFileSync(name, 'utf8')
          .replace(/\r\n/g, '\n')
          .replace(/^export const GR_AG_CONTENT_HASH = .*\n/gm, '') +
        '\0'
    )
  expect(GR_AG_CONTENT_HASH).toBe(hash.digest('hex'))
})
