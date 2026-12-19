import { expect, it } from 'vitest'
import * as fixtures from './editable-fixtures'

it('所有公开的可编辑案例、上下文与嵌套预期均为只读输入', () => {
  function check(value: unknown, path: string): void {
    if (value === null || typeof value !== 'object') return
    if (!Object.isFrozen(value)) throw new Error('可变共享输入：' + path)
    for (const [key, child] of Object.entries(value)) check(child, path + '.' + key)
  }
  for (const [key, value] of Object.entries(fixtures)) check(value, key)
  expect(fixtures.parserCorrectnessCases).toBe(fixtures.parserCorrectness)
})

it('事实集的变异副本各自拥有关键词与规格，不污染原始输入', () => {
  const original = fixtures.factSets.matchRecommendation[0]
  const a = structuredClone(original)
  const b = structuredClone(original)
  a.keywords.push('isolated-keyword')
  a.specs.isolationProbe = 'changed'
  expect(b).toEqual(original)
  expect(b.keywords).not.toContain('isolated-keyword')
  expect(b.specs).not.toHaveProperty('isolationProbe')
  expect(() => original.keywords.push('forbidden')).toThrow(TypeError)
})
