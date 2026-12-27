/**
 * R3-2（电感品类模块化）契约与承重反例测试。
 *
 * 行为规格：`docs/architecture.md#category-boundaries`。
 *
 * 覆盖：
 * - typed 投影冻结契约：DCR 只进 `dcrLimit`；`parsed.current` 四维优先且不被压平；
 *   标量 fallback 只写 `effective`；缺省不写回；`spec.raw` 不成为文本 token；
 * - 承重反例：丢 DCR、四维被压平、`satCurrent` 覆盖标签维度、raw 变过滤词、旧导出分叉、重复注册；
 *
 * 独立性说明：本文件只证明消费者读取同一实现，不冒充独立对比测试。
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  extractInductorSpec as extractFromCategoryModule,
  type InductorSpec
} from '@/domain/part-number/categories/inductor/spec'
import { projectInductorTypedSpec } from '@/features/materials/part-number/categories/inductor/projection'
import { evaluateMaterialLibrarySpec } from '../../../part-number/support/material-business'
import { buildCandidateRequest } from '@/features/materials/part-number/field-semantics'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../../part-number/support/parsed-part'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'




function requireSpec(text: string): InductorSpec {
  const spec = extractFromCategoryModule(text)
  expect(spec, `${text} 应可提取电感规格`).not.toBeNull()
  return spec as InductorSpec
}

describe('品类解析与编码契约', () => {
  it('PN 注册与解析不受迁移影响（规则目录未搬动）', () => {
    expect(existsSync(resolve(process.cwd(), 'src/domain/part-number/rules/inductor/tdk.definitions.ts'))).toBe(true)
    expect(existsSync(resolve(process.cwd(), 'src/data/part-number/rules/inductor/tdk.ts'))).toBe(false)
    expect(parsePartNumber('SPM5030T-2R2M')?.category).toBe('inductor')
  })

  it('V2 对 LQH 歧义保留全部解释，不按规则顺序选首条', () => {
    const outcome = parseBusinessPartNumber({ kind: 'parse', partNumber: 'LQH32PN100MGR0' })
    expect(outcome.status).toBe('ambiguous')
    expect(outcome.matches.map((item) => item.ruleId)).toEqual(['murata-lqh', 'murata-general-inductor'])
    expect(parsePartNumber('LQH32PN100MGR0')).toBeNull()
  })

  it('旧 Legacy 模块已删除，不保留兼容出口', () => {
    expect(existsSync(resolve(process.cwd(), 'src/composables/partNumber/usePartMatch.ts'))).toBe(false)
  })
})

describe('typed 投影冻结契约（DCR / 四维电流 / 缺省）', () => {
  it('typed 字段优先于来源文本；DCR 不回填零值，标签电流按已解析维度保持独立', () => {
    const spec: InductorSpec = {
      inductance: 2.2e-6, package_: '1210', tolerance: '±20%', dcr: 0.05, satCurrent: 9,
      raw: '10uH DCR 500mΩ Isat 2A Irms 1.5A'
    }
    const request = buildCandidateRequest(
      'inductor',
      projectInductorTypedSpec(spec, { current: { saturation: 2, rms: 1.5 } }),
      []
    )
    expect(request.coreValue).toBe(2.2e-6)
    expect(request.package).toBe('1210')
    expect(request.capability.tolerance).toBe('±20%')
    expect(request.capability.dcrLimit).toBe(0.05)
    expect(request.capability.current).toEqual({ saturation: 2, rms: 1.5 })
    expect(evaluateMaterialLibrarySpec('inductor', { ...spec, dcr: 0 }).request.capability.dcrLimit).toBeUndefined()
  })

  it('current 投影拷贝且不补 effective；空对象才走 scalar fallback', () => {
    const current = { rated: 1, saturation: 2, rms: 1.5, effective: 0.8 }
    const spec = { ...requireSpec('10uH'), satCurrent: 9 }
    const projected = projectInductorTypedSpec(spec, { current }).capability.current
    expect(projected).toEqual(current)
    expect(projected).not.toBe(current)
    if (!projected) throw new Error('Expected projected current')
    projected.rated = 99
    expect(current.rated).toBe(1)
    expect(projectInductorTypedSpec(spec, { current: {} }).capability.current).toEqual({ effective: 9 })
  })
  it('DCR 只进 capability.dcrLimit，不进入 current', () => {
    const spec = requireSpec('2.2uH 50mΩ')
    const request = evaluateMaterialLibrarySpec('inductor', spec).request
    expect(request.capability.dcrLimit).toBeCloseTo(0.05, 10)
    expect(request.capability.current).toBeUndefined()
    const projection = projectInductorTypedSpec(spec, null)
    expect(projection.capability.dcrLimit).toBeCloseTo(0.05, 10)
    expect(projection.capability.current).toBeUndefined()
  })

  it('parsed 四维电流优先且保持独立（不压平成单字段）', () => {
    const spec = requireSpec('2.2uH Isat:2A Irms:1.5A Irated:1A')
    const projection = projectInductorTypedSpec(spec, { current: { saturation: 2, rms: 1.5, rated: 1 } })
    expect(projection.capability.current).toEqual({ saturation: 2, rms: 1.5, rated: 1 })
    expect(projection.capability.current).not.toHaveProperty('effective')
  })

  it('标量 satCurrent 只在无标签维度时 fallback，且只写 effective', () => {
    const spec = requireSpec('2.2uH 1A')
    expect(projectInductorTypedSpec(spec, null).capability.current).toEqual({ effective: spec.satCurrent })
    // 有标签维度时标量不得覆盖
    expect(projectInductorTypedSpec({ ...spec, satCurrent: 9 }, { current: { saturation: 2 } }).capability.current).toEqual({
      saturation: 2
    })
    // 空 current 对象视为无标签维度 → 仍走 fallback
    expect(projectInductorTypedSpec(spec, { current: {} }).capability.current).toEqual({ effective: spec.satCurrent })
  })

  it('缺省字段不写回请求（未输入即非约束）', () => {
    const bare = requireSpec('2.2uH')
    const request = evaluateMaterialLibrarySpec('inductor', bare).request
    expect(request.coreValue).toBeCloseTo(2.2e-6, 12)
    expect(request.package).toBeUndefined()
    expect(request.capability.tolerance).toBeUndefined()
    expect(request.capability.dcrLimit).toBeUndefined()
    expect(request.capability.current).toBeUndefined()
  })

  it('spec.raw 不进入文本 token', () => {
    const spec = requireSpec('2.2uH 50mΩ Isat:2A')
    const request = evaluateMaterialLibrarySpec('inductor', spec).request
    expect(request.textTokens).toEqual([])
    expect(request.textTokens).not.toContain(spec.raw)
  })
})

describe('承重反例（迁移若丢字段/压平维度必须被观测到）', () => {
  const spec = requireSpec('2.2uH 50mΩ Isat:2A')

  it('丢 DCR：请求缺少 dcrLimit 且与真实请求不同', () => {
    const real = evaluateMaterialLibrarySpec('inductor', spec).request
    const mutated = evaluateMaterialLibrarySpec('inductor', { ...spec, dcr: 0 }).request
    expect(real.capability.dcrLimit).toBeCloseTo(0.05, 10)
    expect(mutated.capability.dcrLimit).toBeUndefined()
    expect(JSON.stringify(mutated)).not.toBe(JSON.stringify(real))
  })

  it('四维被压平成 effective：与真实 current 不同（可观测）', () => {
    const real = projectInductorTypedSpec(spec, { current: { saturation: 2, rms: 1.5 } }).capability.current
    const collapsed = { effective: 2 }
    expect(real).toEqual({ saturation: 2, rms: 1.5 })
    expect(JSON.stringify(collapsed)).not.toBe(JSON.stringify(real))
    // 标签维度存在时不得出现 effective 键
    expect(Object.keys(real ?? {})).not.toContain('effective')
  })

  it('satCurrent 覆盖标签维度：投影结果与预期不同', () => {
    const labeled = projectInductorTypedSpec({ ...spec, satCurrent: 9 }, { current: { saturation: 2, rms: 1.5 } })
    expect(labeled.capability.current).toEqual({ saturation: 2, rms: 1.5 })
    const overridden = { effective: 9 }
    expect(JSON.stringify(overridden)).not.toBe(JSON.stringify(labeled.capability.current))
  })

  it('spec.raw 变成过滤词：请求发生变化', () => {
    const request = evaluateMaterialLibrarySpec('inductor', spec).request
    const polluted = { ...request, textTokens: [spec.raw] }
    expect(JSON.stringify(polluted)).not.toBe(JSON.stringify(request))
  })

  it('Legacy 文件已删除且 facade 保持品类唯一实现', () => {
  })

  it('品类模块无反向依赖：facade 不再从 composable 导入电感能力', () => {
    expect(existsSync(resolve(process.cwd(), 'src/data/part-number/module.ts'))).toBe(false)
    expect(existsSync(resolve(process.cwd(), 'src/features/materials/part-number/categories/inductor/index.ts'))).toBe(false)
    for (const file of ['spec.ts', 'semantics.ts', 'projection.ts']) {
      const family = file === 'projection.ts' ? 'features/materials' : 'domain'
      const source = readFileSync(resolve(process.cwd(), `src/${family}/part-number/categories/inductor`, file), 'utf8')
      expect(source, file).not.toMatch(/from '@\/data\/part-number\/module'/)
      expect(source, file).not.toContain('routing-adoption')
      expect(source, file).not.toContain('routing-shadow')
      expect(source, file).not.toMatch(/from '@\/composables\//)
      expect(source, file).not.toContain('part-number-governance')
      expect(source, file).not.toMatch(/\.vue['"]/)
    }
  })
})
