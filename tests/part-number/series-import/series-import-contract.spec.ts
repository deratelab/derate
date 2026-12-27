/** 独立 recipe/schema 与 Level 契约；无 CLI/Git/签名装配，原用例和 expected 原样迁移。 */
import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { statSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { readSeriesConfigRegistry } from '../../../tools/part-number-series-import/workflow/config-registry'
import { parseRecipe, parseSeriesConfig, readRecipe } from '../../../tools/part-number-series-import/workflow/recipe'
import { classifyLevel } from '../../../tools/part-number-series-import/workflow/levels'

const BASE = 'ISOLATED_WORKFLOW_BASELINE'
const CONFIG_REGISTRY = path.resolve(process.cwd(), 'tests/fixtures/part-number/series-import/config-registry')
function jsonOf<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

describe('workflow — recipe / 系列配置 schema 校验', () => {
  const validRecipe = () => ({
    schemaVersion: 1,
    input: { manifestPath: '../../cctc-tcc.source-manifest.v1.json' },
    seriesConfigPath: 'config-registry',
    oracle: { corpusPath: 'cctc-tcc.oracle-corpus.json' }
  })

  it('未知 schemaVersion 拒绝', () => {
    expect(() => parseRecipe({ ...validRecipe(), schemaVersion: 2 })).toThrow(/schemaVersion 必须为 1/)
  })

  it('未知字段拒绝（不静默生效）', () => {
    expect(() => parseRecipe({ ...validRecipe(), somethingElse: true })).toThrow(/未知字段/)
  })

  it('manifestPath 与 batchProfile 必须严格二选一', () => {
    expect(() => parseRecipe({ ...validRecipe(), input: {} })).toThrow(/严格二选一/)
    expect(() =>
      parseRecipe({ ...validRecipe(), input: { manifestPath: 'a.json', batchProfile: 'b' } })
    ).toThrow(/严格二选一/)
  })

  it('直接 manifest 路径缺 seriesConfigPath 时拒绝', () => {
    const recipe = validRecipe()
    delete (recipe as Record<string, unknown>).seriesConfigPath
    expect(() => parseRecipe(recipe)).toThrow(/seriesConfigPath 为必需项/)
  })

  it('batch profile 不接受 seriesConfigPath（沿用原身份/映射）', () => {
    expect(() =>
      parseRecipe({
        schemaVersion: 1,
        input: { batchProfile: 'scientic-all-series-source' },
        seriesConfigPath: 'x',
        oracle: { preset: 'scientic-source-contract-corpus' }
      })
    ).toThrow(/不接受 seriesConfigPath/)
  })

  it('oracle 缺失或未知 preset 均拒绝（不静默忽略）', () => {
    const recipe = validRecipe()
    delete (recipe as Record<string, unknown>).oracle
    expect(() => parseRecipe(recipe)).toThrow(/recipe\.oracle/)
    expect(() => parseRecipe({ ...validRecipe(), oracle: { corpusPath: 'a', preset: 'b' } })).toThrow(/严格二选一/)
  })

  it('系列配置：未知类别 / 未知 parser mode / 非布尔 templateAvailable 均拒绝', () => {
    const base = jsonOf<Record<string, unknown>>(path.join(CONFIG_REGISTRY, 'cctc-tcc.series-config.json'))
    expect(() => parseSeriesConfig({ ...base, category: 'capacitor' })).toThrow(/不在允许集合/)
    expect(() =>
      parseSeriesConfig({ ...base, runtimeBinding: { ...(base.runtimeBinding as object), mode: 'AUTO' } })
    ).toThrow(/不在允许集合/)
    expect(() => parseSeriesConfig({ ...base, templateAvailable: 'yes' })).toThrow(/必须是布尔值/)
  })

  it('registry 目录按 seriesKey 解析；重复 seriesKey 拒绝', () => {
    const registry = readSeriesConfigRegistry(CONFIG_REGISTRY)
    expect(registry.configs.map((item) => item.seriesKey)).toContain('cctc-tcc')
    for (const { runtimeBinding } of registry.configs) {
      expect(statSync(runtimeBinding.adapterPath).isFile()).toBe(true)
    }

    const scratch = mkdtempSync(path.join(tmpdir(), 'series-config-dup-'))
    try {
      const text = readFileSync(path.join(CONFIG_REGISTRY, 'cctc-tcc.series-config.json'), 'utf8')
      writeFileSync(path.join(scratch, 'a.series-config.json'), text, 'utf8')
      writeFileSync(path.join(scratch, 'b.series-config.json'), text, 'utf8')
      expect(() => readSeriesConfigRegistry(scratch)).toThrow(/重复.*seriesKey|seriesKey.*重复/)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  it('recipe 文件不存在时拒绝', () => {
    expect(() => readRecipe(path.join(CONFIG_REGISTRY, 'nope.json'))).toThrow(/recipe 文件不存在/)
  })
})

describe('workflow — Level 分级', () => {
  it('Level 1：仅数据/证据变更', () => {
    const decision = classifyLevel({
      base: BASE,
      changedFiles: ['docs/maintenance/evidence/x/samsung-cl.source-manifest.v1.json'],
    })
    expect(decision.level).toBe(1)
    expect(decision.scope).toBe('KNOWN')
    expect(decision.requiredChecks.join()).toContain('双次回放及输入换序')
  })

  it('Level 2：新增或修改系列配置', () => {
    expect(
      classifyLevel({ base: BASE, changedFiles: ['x/cctc-tcc.series-config.json'] })
        .level
    ).toBe(2)
  })

  it('Level 3：核心实现变更 → 退出轻量流程，不自动修改核心契约', () => {
    const decision = classifyLevel({
      base: BASE,
      changedFiles: ['tools/part-number-series-import/field-defaults-override.ts'],
    })
    expect(decision.level).toBe(3)
    expect(decision.exitLightweightFlow).toBe(true)
    expect(decision.coreFiles).toContain('tools/part-number-series-import/field-defaults-override.ts')
  })

  it('未知范围：未指定 base 时不分级、不自动低级 PASS', () => {
    const decision = classifyLevel({ base: null, changedFiles: [] })
    expect(decision.level).toBeNull()
    expect(decision.scope).toBe('UNKNOWN_SCOPE')
    expect(decision.exitLightweightFlow).toBe(true)
  })
})
