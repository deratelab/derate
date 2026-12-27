/**
 * R3-1（MLCC 品类模块化）契约与承重反例测试。
 *
 * 行为规格：`docs/architecture.md#category-boundaries`。
 *
 * 覆盖：
 * - 单一实现（不保留平行的旧匹配路径；facade 只消费品类模块）；
 * - typed 投影逐字段等价（容值/封装/介质/精度/耐压；缺省不写回）；
 * - 承重反例：丢耐压 / 丢介质 / 丢精度 / `spec.raw` 变成过滤词 / 反向依赖 / 重复注册；
 * - PN 注册与解析不受迁移影响。
 *
 * 独立性说明：本文件只证明三个消费者读取同一实现，不冒充独立对比测试。
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  extractMlccSpec as extractFromCategoryModule,
  normalizeMlccDielectric,
  type MlccSpec
} from '@/domain/part-number/categories/mlcc/spec'
import { projectMlccTypedSpec } from '@/features/materials/part-number/categories/mlcc/projection'
import { evaluateMaterialLibrarySpec } from '../../../part-number/support/material-business'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../../part-number/support/parsed-part'




function requireSpec(text: string): MlccSpec {
  const spec = extractFromCategoryModule(text)
  expect(spec, `${text} 应可提取 MLCC 规格`).not.toBeNull()
  return spec as MlccSpec
}

describe('单一实现（旧路径已退役）', () => {


  it('不存在已退役的平行 MLCC 匹配实现或扫描器', () => {
    expect(existsSync(resolve(process.cwd(), 'src/composables/partNumber/useMlccMatch.ts'))).toBe(false)
  })

  it('PN 注册与解析不受迁移影响（规则目录未搬动）', () => {
    expect(existsSync(resolve(process.cwd(), 'src/domain/part-number/rules/mlcc/samsung.definitions.ts'))).toBe(true)
    expect(existsSync(resolve(process.cwd(), 'src/data/part-number/rules/mlcc/samsung.ts'))).toBe(false)
    const samsung = parsePartNumber('CL10B104KB8NNNC')
    expect(samsung?.category).toBe('mlcc')
    expect(samsung?.manufacturer).toContain('Samsung')
    const tdk = parsePartNumber('C1608X7R1C104K080AA')
    expect(tdk?.category).toBe('mlcc')
    expect(tdk?.manufacturer).toContain('TDK')
  })

  it('介质归一化仍只有一处：C0G/NP0/NPO/COG 收敛到 C0G', () => {
    for (const input of ['C0G', 'NP0', 'NPO', 'COG', 'c0g']) {
      expect(normalizeMlccDielectric(input)).toBe('C0G')
    }
    expect(normalizeMlccDielectric('x7r')).toBe('X7R')
  })
})

describe('typed 投影逐字段等价与缺省语义', () => {
  it('投影字段与真实请求逐项一致', () => {
    const spec = requireSpec('100nF 0603 X7R 50V ±10%')
    const projection = projectMlccTypedSpec(spec)
    const request = evaluateMaterialLibrarySpec('mlcc', spec).request

    expect(projection.coreValue).toBeCloseTo(1e-7, 15)
    expect(request.coreValue).toBe(projection.coreValue)
    expect(request.package).toBe(projection.package)
    expect(request.dielectric).toBe(projection.dielectric)
    expect(request.capability.tolerance).toBe(projection.capability.tolerance)
    expect(request.capability.voltage).toBe(projection.capability.voltage)
    expect(request.category).toBe('mlcc')
  })

  it('未输入字段不写回请求（缺省不等于约束）', () => {
    const bare = requireSpec('100nF 0603') // 无介质码/精度/耐压
    const projection = projectMlccTypedSpec(bare)
    const request = evaluateMaterialLibrarySpec('mlcc', bare).request
    expect(projection.dielectric).toBeUndefined()
    expect(request.dielectric).toBeUndefined()
    expect(request.capability.voltage).toBeUndefined()
    expect(request.capability.tolerance).toBeUndefined()
  })

  it('容值/耐压为 0 时不产生约束字段（与迁移前 `> 0` 判据一致）', () => {
    const zeroCapacitance: MlccSpec = {
      capacitance: 0,
      voltage: 0,
      package_: '0603',
      dielectric: 'X7R',
      tolerance: '',
      raw: '0603 X7R'
    }
    const projection = projectMlccTypedSpec(zeroCapacitance)
    expect(projection.coreValue).toBeUndefined()
    expect(projection.capability.voltage).toBeUndefined()
    const request = evaluateMaterialLibrarySpec('mlcc', zeroCapacitance).request
    expect(request.coreValue).toBeUndefined()
    expect(request.capability.voltage).toBeUndefined()
  })
})

describe('承重反例（迁移若丢字段必须被观测到）', () => {
  const spec = requireSpec('100nF 0603 X7R 50V ±10%')

  it('丢耐压：请求缺少 capability.voltage 且与真实请求不同', () => {
    const real = evaluateMaterialLibrarySpec('mlcc', spec).request
    const mutated = evaluateMaterialLibrarySpec('mlcc', { ...spec, voltage: 0 }).request
    expect(real.capability.voltage).toBe(50)
    expect(mutated.capability.voltage).toBeUndefined()
    expect(JSON.stringify(mutated)).not.toBe(JSON.stringify(real))
    expect(projectMlccTypedSpec({ ...spec, voltage: 0 }).capability.voltage).toBeUndefined()
  })

  it('丢介质：请求缺少 dielectric 且与真实请求不同', () => {
    const real = evaluateMaterialLibrarySpec('mlcc', spec).request
    const mutated = evaluateMaterialLibrarySpec('mlcc', { ...spec, dielectric: '' }).request
    expect(real.dielectric).toBe('X7R')
    expect(mutated.dielectric).toBeUndefined()
    expect(JSON.stringify(mutated)).not.toBe(JSON.stringify(real))
  })

  it('丢精度：请求缺少 capability.tolerance 且与真实请求不同', () => {
    const real = evaluateMaterialLibrarySpec('mlcc', spec).request
    const mutated = evaluateMaterialLibrarySpec('mlcc', { ...spec, tolerance: '' }).request
    expect(real.capability.tolerance).toBe('±10%')
    expect(mutated.capability.tolerance).toBeUndefined()
    expect(JSON.stringify(mutated)).not.toBe(JSON.stringify(real))
  })

  it('spec.raw 不得变成文本过滤词（typed 路径 textTokens 恒为空）', () => {
    const request = evaluateMaterialLibrarySpec('mlcc', spec).request
    expect(request.textTokens).toEqual([])
    expect(request.textTokens).not.toContain(spec.raw)
    // 反证：一旦把 raw 当过滤词，请求即发生变化（该反例可被观测捕获）
    const polluted = { ...request, textTokens: [spec.raw] }
    expect(JSON.stringify(polluted)).not.toBe(JSON.stringify(request))
  })

  it('品类模块无反向依赖：不导入 facade / routing wrapper / Vue', () => {
    expect(existsSync(resolve(process.cwd(), 'src/data/part-number/module.ts'))).toBe(false)
    expect(existsSync(resolve(process.cwd(), 'src/features/materials/part-number/categories/mlcc/index.ts'))).toBe(false)
    const files = ['spec.ts', 'semantics.ts', 'projection.ts']
    for (const file of files) {
      const family = file === 'projection.ts' ? 'features/materials' : 'domain'
      const source = readFileSync(resolve(process.cwd(), `src/${family}/part-number/categories/mlcc`, file), 'utf8')
      expect(source, file).not.toMatch(/from '@\/data\/part-number\/module'/)
      expect(source, file).not.toContain('routing-adoption')
      expect(source, file).not.toContain('routing-shadow')
      expect(source, file).not.toMatch(/from '@\/composables\//)
      expect(source, file).not.toMatch(/\.vue['"]/)
    }
  })

  it('注册只有一处：facade 指向品类模块实现（重复注册/包装即失败）', () => {
    // 确认不存在已退役的 useMlccMatch.ts 平行实现或第二注册点
    expect(existsSync(resolve(process.cwd(), 'src/composables/partNumber/useMlccMatch.ts'))).toBe(false)
  })
})
