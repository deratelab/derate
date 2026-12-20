import { expect, it } from 'vitest'
import { evaluateMaterialLibraryText } from './support/historical-material-business'
import { partDatabase } from './support/historical-reference-catalog'
import { buildSeriesRegistry, parseSearchQuery } from '@/features/materials/part-number/search-query'
import { normalizeSeriesToken } from '@/domain/part-number/query-tokens'

it('S01-S8：注册表仅来自未验证参考库已登记 series（随包料号库盘点清单）', () => {
  const inductorRegistry = buildSeriesRegistry('inductor', partDatabase)
  for (const series of ['LQH32P', 'VLS252010', 'SPM5030', 'WE-TPC', 'SWPA5040']) {
    expect(inductorRegistry.byToken.get(normalizeSeriesToken(series)), series).toBe(series)
  }
  const mlccRegistry = buildSeriesRegistry('mlcc', partDatabase)
  for (const series of ['GRM', 'CL', 'C', 'CC']) {
    expect(mlccRegistry.byToken.get(normalizeSeriesToken(series)), series).toBe(series)
  }
  // 未登记字符串不得进入注册表（不发明系列）
  expect(inductorRegistry.byToken.has(normalizeSeriesToken('LQH99X'))).toBe(false)
  // resistor 解析路径不查注册表：电阻登记 series（如 RC0402）不会成为查询侧系列约束
  const resistorQuery = parseSearchQuery('resistor', '10k RC0402', partDatabase)
  expect(resistorQuery.series).toBeUndefined()
  expect(resistorQuery.textTokens).toContain('RC0402')
})

it('按 10μH 检索到数据库条目（走正式查询入口）', () => {
  const out = evaluateMaterialLibraryText('10uH', 'inductor')
  expect(out.complete).toBe(true)
  expect(out.decisions.length).toBeGreaterThan(0)
  expect(out.decisions.some((r) => r.fact.entry.specs.inductance === '10μH')).toBe(true)
  expect(out.decisions.some((r) => r.fact.entry.partNumber === 'LQH32PN100MGR0')).toBe(true)
})

it('按感值检索到已有 LQH 条目，来源保持 bundled-unverified', () => {
  const out = evaluateMaterialLibraryText('10uH', 'inductor')
  const hit = out.decisions.find((decision) => decision.fact.entry.partNumber === 'LQH32PN100MGR0')
  expect(out.complete).toBe(true)
  expect(hit?.fact.source).toBe('bundled-unverified')
  expect(hit?.eligibleForVerifiedSelection).toBe(false)
  expect(hit?.automaticApplication).toBe(false)
})

it('库内 GR 命中（0603 10k）在 100V 请求下仍返回并显示不满足', () => {
  const outcome = evaluateMaterialLibraryText('10kΩ 0603 ±1% 100V', 'resistor')
  const hit = outcome.decisions.find((c) => c.fact.entry.partNumber === 'GR0603F10KT5G00')
  expect(hit, '库内候选必须保留').toBeTruthy()
  expect(hit!.fact.source).toBe('bundled-unverified')
  expect(hit!.eligibleForVerifiedSelection).toBe(false)
  expect(hit!.comparison.voltageReference).toMatchObject({ requestedV: 100, mwvV: 75, status: 'unsatisfied' })
})
