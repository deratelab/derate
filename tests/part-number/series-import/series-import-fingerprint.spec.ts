import { describe, expect, it } from 'vitest'
import { classifyLevel } from '../../../tools/part-number-series-import/workflow/levels'
import {
  buildPresetComparisons,
  catalogDigestOf,
  decideWorkflowStatus,
  implementationDigestOf,
  semanticFingerprintOf
} from '../../../tools/part-number-series-import/workflow/run'

const BASE = 'ISOLATED_WORKFLOW_BASELINE'

describe('REWORK R5 — 语义账单绑定', () => {
  it('承重反例：同计数但规格不同 → catalog 绑定摘要必须改变', () => {
    const base = [
      { partNumber: 'X1', manufacturer: 'M', category: 'mlcc', series: 'X', specs: { voltage: '98V', size: '0402' } },
      { partNumber: 'X2', manufacturer: 'M', category: 'mlcc', series: 'X', specs: { voltage: '50V', size: '0603' } }
    ]
    const changed = [
      { partNumber: 'X1', manufacturer: 'M', category: 'mlcc', series: 'X', specs: { voltage: '99V', size: '0402' } },
      { partNumber: 'X2', manufacturer: 'M', category: 'mlcc', series: 'X', specs: { voltage: '50V', size: '0603' } }
    ]
    expect(base).toHaveLength(changed.length)
    expect(catalogDigestOf(base)).not.toBe(catalogDigestOf(changed))
    // 键顺序不应影响摘要（稳定序列化）
    const reordered = [
      { specs: { size: '0402', voltage: '98V' }, series: 'X', category: 'mlcc', manufacturer: 'M', partNumber: 'X1' },
      { specs: { size: '0603', voltage: '50V' }, series: 'X', category: 'mlcc', manufacturer: 'M', partNumber: 'X2' }
    ]
    expect(catalogDigestOf(reordered)).toBe(catalogDigestOf(base))
  })

  it('承重反例：实现字节改变 → 实现身份摘要必须改变（同文件同数量）', () => {
    const files = ['a.ts', 'b.ts']
    const first = implementationDigestOf(files, (file) => (file === 'a.ts' ? 'A'.repeat(64) : 'B'.repeat(64)))
    const second = implementationDigestOf(files, (file) => (file === 'a.ts' ? 'C'.repeat(64) : 'B'.repeat(64)))
    expect(files).toHaveLength(2)
    expect(first).not.toBe(second)
    // 输入顺序无关
    expect(implementationDigestOf([...files].reverse(), (file) => (file === 'a.ts' ? 'A'.repeat(64) : 'B'.repeat(64)))).toBe(first)
  })

  it('语义指纹由绑定输入派生：任一输入摘要变化都会改变指纹', () => {
    const base = [
      { name: 'catalog', digest: 'A'.repeat(64), status: 'BOUND' as const, inputs: ['catalog'] },
      { name: 'proposal', digest: 'B'.repeat(64), status: 'BOUND' as const, inputs: ['proposal'] }
    ]
    const changed = [
      { name: 'catalog', digest: 'A'.repeat(64), status: 'BOUND' as const, inputs: ['catalog'] },
      { name: 'proposal', digest: 'C'.repeat(64), status: 'BOUND' as const, inputs: ['proposal'] }
    ]
    expect(semanticFingerprintOf(base)).not.toBe(semanticFingerprintOf(changed))
    // 输入顺序无关（顺序不是语义）
    expect(semanticFingerprintOf([...base].reverse())).toBe(semanticFingerprintOf(base))
  })
})

describe('REWORK2 R1 — 真实 runner 的已变更依赖必须参与风险升级', () => {
  it('分级：声明范围外但属实际消费依赖的配置变更 → 至少 Level 2', () => {
    const decision = classifyLevel({
      base: BASE,
      changedFiles: ['docs/maintenance/evidence/x/samsung-cl.source-manifest.v1.json'],
      dependencyChangedFiles: ['docs/maintenance/evidence/x/samsung-cl.series-config.json'],
      templateAvailable: true
    })
    expect(decision.level).toBe(2)
  })

  it('分级：共享实现已存在的隔离基线下，纯数据增量仍为 Level 1（能力保留）', () => {
    const decision = classifyLevel({
      base: BASE,
      changedFiles: ['docs/maintenance/evidence/x/samsung-cl.source-manifest.v1.json'],
      dependencyChangedFiles: [],
      templateAvailable: true
    })
    expect(decision.level).toBe(1)
    expect(decision.scope).toBe('KNOWN')
  })

  it('分级：依赖清单中的实现文件（含 `frontend-tauri/` 前缀形式）同样升级', () => {
    const decision = classifyLevel({
      base: BASE,
      changedFiles: ['docs/maintenance/evidence/x/a.source-manifest.v1.json'],
      dependencyChangedFiles: ['frontend-tauri/src/data/part-number/rules/mlcc/samsung.definitions.ts'],
      templateAvailable: true
    })
    expect(decision.level).toBe(3)
    expect(decision.coreFiles.join()).toMatch(/rules\/mlcc\/samsung\.definitions\.ts/)
  })
})

describe('REWORK2 R4b — preset 独立对照必须能检出计数漂移', () => {
  it('归档计数与当前输出一致 → 全 MATCH；漂移 → MISMATCH', () => {
    const archived = { placeholderUniqueStrings: 452, uniquePartNumberStrings: 2408 }
    const live = { templateCount: 452, brochureCandidateCount: 1956 }
    const aligned = buildPresetComparisons(archived, live)
    expect(aligned.every((item) => item.matches)).toBe(true)

    // 单变量：当前输出计数漂移 → 该维度必须判为不一致
    const drifted = buildPresetComparisons(archived, { templateCount: 999, brochureCandidateCount: 1956 })
    expect(drifted.find((item) => item.dimension === 'placeholderUniqueStrings')?.matches).toBe(false)

    // 单变量：候选计数漂移只影响第二维度（候选 PN + 模板）
    const driftedSecond = buildPresetComparisons(archived, { templateCount: 452, brochureCandidateCount: 0 })
    expect(driftedSecond.find((item) => item.dimension === 'placeholderUniqueStrings')?.matches).toBe(true)
    expect(driftedSecond.find((item) => item.dimension === 'uniquePartNumberStrings')?.matches).toBe(false)

    // 单变量：归档缺少某维度计数 → 不得视为一致
    const missing = buildPresetComparisons({ placeholderUniqueStrings: 452 }, live)
    expect(missing.find((item) => item.dimension === 'uniquePartNumberStrings')?.matches).toBe(false)
  })
})

describe('REWORK2 R4 — PASS 必须绑定已完成的必要验证', () => {
  it('parser 字段对照参与 Verdict：与独立 expected 不一致 → FAIL', () => {
    const decision = decideWorkflowStatus({
      exitLightweightFlow: false,
      sourceStatus: 'PARTIAL',
      oraclePassed: true,
      proposalPresent: true,
      evaluator: { checked: 5, matched: 5, misses: [], unavailable: [] },
      parser: { checked: 5, parsed: 5, unsupported: [], mismatches: ['X(size)'], notApplicable: null }
    })
    expect(decision.status).toBe('FAIL')
    expect(decision.failures.join()).toMatch(/parser/)
  })

  it('parser 执行异常与正常 unsupported 分离：异常影响 Verdict，unsupported 保留 gap', () => {
    const crashed = decideWorkflowStatus({
      exitLightweightFlow: false,
      sourceStatus: 'PARTIAL',
      oraclePassed: true,
      proposalPresent: true,
      evaluator: { checked: 5, matched: 5, misses: [], unavailable: [] },
      parser: { checked: 5, parsed: 0, unsupported: [], mismatches: [], notApplicable: 'PARSER_UNAVAILABLE:boom' }
    })
    expect(crashed.status).toBe('FAIL')
    expect(crashed.failures.join()).toMatch(/PARSER_UNAVAILABLE|parser/)

    const unsupported = decideWorkflowStatus({
      exitLightweightFlow: false,
      sourceStatus: 'PARTIAL',
      oraclePassed: true,
      proposalPresent: true,
      evaluator: { checked: 5, matched: 5, misses: [], unavailable: [] },
      parser: { checked: 5, parsed: 3, unsupported: ['Y(size)'], mismatches: [], notApplicable: null }
    })
    // EXACT_ONLY 未覆盖属合法不支持：不失败，但保留 gap
    expect(unsupported.status).toBe('PASS')
    expect(unsupported.gaps.join()).toMatch(/未覆盖/)
  })
})

describe('REWORK2 R5 — semanticFingerprint 从实际消费对象构建', () => {
  it('catalog 摘要绑定内存 evaluator 消费的 description/keywords', () => {
    const base = [
      { partNumber: 'X1', manufacturer: 'M', category: 'mlcc', series: 'X', specs: { voltage: '50V' }, description: 'A', keywords: ['k1'] }
    ]
    const sameIdentityDifferentPresentation = [
      { partNumber: 'X1', manufacturer: 'M', category: 'mlcc', series: 'X', specs: { voltage: '50V' }, description: 'B', keywords: ['k2'] }
    ]
    expect(catalogDigestOf(base)).not.toBe(catalogDigestOf(sameIdentityDifferentPresentation))
  })
})
