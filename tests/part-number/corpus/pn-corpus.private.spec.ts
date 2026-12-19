/**
 * PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION —— 治理入口（G01/G02/G03）。
 *
 * 现行测试规范：`docs/architecture.md#testing-contract`
 * 本文件保留既有 corpus 契约；G03 仅维护有限历史证据与退役门槛。
 *
 * 本 spec 只做验证与产出，不改 runtime：
 * - G01：schema、basis validator（拒绝 RAW_PN 作为 oracle）、raw manifest 指纹/行数、registry/loader；
 * - G02：迁移用例统一执行（canonical + generated，per executionId），既有测试保持双跑；
 * - G03：有限历史映射的证据完整性与候选淘汰门槛。
 */
import { describe, expect, it } from 'vitest'
import { writeFileSync } from 'fs'
import { resolve } from 'path'
import { fixtureOut } from '../audit/crosscheck-fixtures'
import { getCorpusContext } from './context'
import { buildCorpusRegistry } from './registry'
import { DEFAULT_CORPUS_PROVIDERS } from './providers'
import { RAW_EVIDENCE_MANIFEST, verifyRawManifest } from './raw-manifest'
import {
  validateCanonicalCase,
  validateCorpusItems,
  validateGeneratedCase
} from './basis-validator'
import { failureText, runExecutionInstance } from './runner'
import { buildCorpusReport, formatCorpusReport } from './corpus-report'
import type { CanonicalCase, GeneratedCase } from './case-schema'
import { caseKeyOf } from './case-schema'
import { parserCorrectnessCases } from '../support/editable-fixtures'

/** 已确认期望 = editable JSON 全部行 + 一条 governance-schema-probe（同 caseId、不同 inputContext）。 */
const CONFIRMED_CASES = parserCorrectnessCases.length + 1

// ── 一次性构建（确定性纯函数组合） ──
const context = getCorpusContext()
const registry = buildCorpusRegistry({ context, providers: DEFAULT_CORPUS_PROVIDERS })
const rawVerification = verifyRawManifest()
const observations = registry.executionInstances.map((instance) =>
  runExecutionInstance(instance, registry)
)
const report = buildCorpusReport({
  registry,
  raw: rawVerification,
  auditSummary: context.audit.summary,
  representativePns: context.selection.selected.map((entry) => entry.pn),
  execution: observations
})

/** 校验器探针上下文 */
const VALIDATION_CONTEXT = {
  knownTemplateIds: new Set(context.templates.map((template) => template.templateId)),
  knownParentCaseIds: new Set(registry.cases.map((item) => item.caseId))
}

/** 构造合法 canonical case（用于负向对照） */
function sampleCase(overrides: Partial<CanonicalCase> = {}): CanonicalCase {
  const base: CanonicalCase = {
    caseId: 'conf:validator-probe',
    inputContext: 'FREE_TEXT_SEARCH',
    category: 'resistor',
    input: '0402 4K7 ±5%',
    expectation: {
      kind: 'EXACT_PN',
      pn: 'GR0402J4K7TAG00',
      spec: { package_: '0402', resistance: 4700, tolerance: '±5%' }
    },
    expectationBasis: 'CONFIRMED_EXPECTATION',
    provenance: {
      kind: 'confirmed_expectation',
      file: 'tests/part-number/parser-correctness.spec.ts',
      locator: 'L53-59',
      evidenceCaseIds: [],
      migration: 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION'
    },
    introducedBy: 'PART_NUMBER_PARSER_CORRECTNESS',
    tags: ['resistor', 'confirmed-expectation']
  }
  return { ...base, ...overrides }
}

/** 构造合法 generated case（用于负向对照） */
function sampleGenerated(overrides: Partial<GeneratedCase> = {}): GeneratedCase {
  return {
    caseId: 'gen:raw:gaintOhm.json#1:TPL-CN-SIZE-FIRST',
    parentCaseId: 'raw:gaintOhm.json#1',
    templateId: 'TPL-CN-SIZE-FIRST',
    inputContext: 'FREE_TEXT_SEARCH',
    input: '贴片电阻 0201 0Ω ±5% 1/20W',
    expectation: {
      kind: 'EXACT_PN',
      pn: 'GR0201J0RTBG00',
      spec: { package_: '0201', resistance: 0, tolerance: '±5%' }
    },
    expectationBasis: 'FROZEN_RULE',
    provenance: {
      kind: 'template_generated',
      file: 'tests/part-number/audit/desc-templates.ts',
      locator: 'TPL-CN-SIZE-FIRST',
      evidenceCaseIds: [],
      parentCaseId: 'raw:gaintOhm.json#1',
      templateId: 'TPL-CN-SIZE-FIRST',
      migration: 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION'
    },
    introducedBy: 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION',
    tags: ['resistor', 'template-generated'],
    generationConfig: { series: 'GR', package_: '0201', power: 0, unitless: false },
    ...overrides
  }
}

const issueCodes = (issues: Array<{ code: string }>): string[] => issues.map((issue) => issue.code)

describe('G01 raw evidence manifest', () => {
  it('manifest 宣言与磁盘实际一致（内容指纹 + 行数 + 字节数）', () => {
    expect(rawVerification.issues).toEqual([])
    expect(rawVerification.ok).toBe(true)
  })

  it('manifest 行数与 audit 逐源行数一致，且合计等于 raw 记录总数', () => {
    for (const entry of RAW_EVIDENCE_MANIFEST) {
      expect(
        context.audit.summary.rowsBySource[entry.source],
        `${entry.source} 的 manifest 行数与 audit 行数不一致`
      ).toBe(entry.records)
      expect(resolve(process.cwd(), entry.file).startsWith(process.cwd())).toBe(true)
    }
    expect(rawVerification.totalRecords).toBe(context.audit.summary.totalRows)
    expect(context.audit.summary.totalRows).toBe(3992)
    expect(rawVerification.manifestFingerprint).toMatch(/^[0-9A-F]{64}$/)
  })

  it('raw evidence 只读：观测前后指纹不变（生成不写回 raw fixture）', () => {
    const before = verifyRawManifest()
    // 触发一次完整 corpus 构建与执行
    const again = buildCorpusRegistry({ context: getCorpusContext(), providers: DEFAULT_CORPUS_PROVIDERS })
    again.executionInstances.slice(0, 5).forEach((instance) => runExecutionInstance(instance, again))
    const after = verifyRawManifest()
    expect(after.manifestFingerprint).toBe(before.manifestFingerprint)
    expect(after.issues).toEqual([])
    expect(report.rawEvidence.entries.every((entry) => entry.verified)).toBe(true)
  })

  it('raw evidence 与订正记录分开登记', () => {
    const correction = RAW_EVIDENCE_MANIFEST.filter((entry) => entry.role === 'correction_record')
    expect(correction.map((entry) => entry.source)).toEqual(['bclass_regen.json'])
    expect(report.rawEvidence.roleTotals.correctionRecord).toBe(56)
    expect(report.rawEvidence.roleTotals.rawEvidence).toBe(3992 - 56)
  })
})

describe('G01 canonical case schema 与 validator', () => {
  it('语料自身通过全部 schema/validator 校验（issues 为空）', () => {
    expect(registry.issues.map((issue) => `${issue.code}:${issue.caseId}`)).toEqual([])
  })

  it('每条 canonical case 具备 caseId / inputContext / 输入 / 期望 / 依据 / provenance / introducedBy / tags', () => {
    for (const item of registry.cases) {
      expect(item.caseId.length, 'caseId').toBeGreaterThan(0)
      expect(item.inputContext.length, `${item.caseId} inputContext`).toBeGreaterThan(0)
      expect(item.input.trim().length, `${item.caseId} input`).toBeGreaterThan(0)
      expect(item.expectation.kind.length, `${item.caseId} expectation`).toBeGreaterThan(0)
      expect(item.expectationBasis.length, `${item.caseId} basis`).toBeGreaterThan(0)
      expect(item.provenance.file.length, `${item.caseId} provenance.file`).toBeGreaterThan(0)
      expect(item.provenance.locator.length, `${item.caseId} provenance.locator`).toBeGreaterThan(0)
      expect(item.introducedBy.length, `${item.caseId} introducedBy`).toBeGreaterThan(0)
      expect(item.tags.length, `${item.caseId} tags`).toBeGreaterThan(0)
    }
    // 确定性快照：raw 证据集 + 已确认期望（editable JSON 行数）+ 手工 regression
    expect(registry.cases.length).toBe(20 + CONFIRMED_CASES + 10)
    expect(report.caseKinds.evidenceBacked).toBe(20)
    expect(report.caseKinds.confirmedExpectation).toBe(CONFIRMED_CASES)
    expect(report.caseKinds.manualRegression).toBe(10)
  })

  it('generated case 必须引用 parent canonical case + templateId（且 parent 存在）', () => {
    expect(registry.generated.length).toBeGreaterThan(0)
    for (const item of registry.generated) {
      expect(item.parentCaseId, `${item.caseId} parent`).not.toBe('')
      expect(item.templateId, `${item.caseId} template`).not.toBe('')
      expect(registry.byCaseId.has(item.parentCaseId), `${item.caseId} parent 未注册`).toBe(true)
      expect(item.expectationBasis, `${item.caseId} 继承依据`).not.toBe('UNRESOLVED')
      expect(item.expectationBasis).not.toBe('RAW_PN')
    }
    expect(report.generatedIntegrity.withParent).toBe(report.generatedIntegrity.total)
    expect(report.generatedIntegrity.withTemplate).toBe(report.generatedIntegrity.total)
    expect(report.generatedIntegrity.distinctTemplates).toBeGreaterThan(1)
  })

  it('负向对照：RAW_PN 不得作为 oracle', () => {
    const issues = validateCanonicalCase(
      sampleCase({
        expectationBasis: 'RAW_PN',
        provenance: {
          kind: 'raw_fixture',
          file: 'tests/fixtures/part-number/gaintOhm.json',
          locator: '#1',
          evidenceCaseIds: ['gaintOhm.json#1'],
          migration: 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION'
        }
      }),
      VALIDATION_CONTEXT
    )
    expect(issueCodes(issues)).toContain('RAW_PN_NOT_ORACLE')
  })

  it('负向对照：UNRESOLVED 不得携带 verified expectation', () => {
    const issues = validateCanonicalCase(sampleCase({ expectationBasis: 'UNRESOLVED' }), VALIDATION_CONTEXT)
    expect(issueCodes(issues)).toContain('UNRESOLVED_CANNOT_CARRY_EXPECTATION')
  })

  it('负向对照：provenance 不完整 / introducedBy / tags 缺失均被拒绝', () => {
    expect(
      issueCodes(
        validateCanonicalCase(
          sampleCase({
            provenance: {
              kind: 'confirmed_expectation',
              file: '',
              locator: '',
              evidenceCaseIds: [],
              migration: 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION'
            }
          }),
          VALIDATION_CONTEXT
        )
      )
    ).toContain('PROVENANCE_INCOMPLETE')

    expect(
      issueCodes(
        validateCanonicalCase(
          sampleCase({ introducedBy: '' as CanonicalCase['introducedBy'] }),
          VALIDATION_CONTEXT
        )
      )
    ).toContain('INTRODUCED_BY_MISSING')

    expect(issueCodes(validateCanonicalCase(sampleCase({ tags: [] }), VALIDATION_CONTEXT))).toContain(
      'TAG_MISSING'
    )

    expect(
      issueCodes(
        validateCanonicalCase(sampleCase({ tags: ['unknown-tag' as CanonicalCase['tags'][number]] }), VALIDATION_CONTEXT)
      )
    ).toContain('TAG_UNKNOWN')
  })

  it('负向对照：依据与证据类型必须匹配（如 CORRECTION_RECORD 必须来自订正记录）', () => {
    const issues = validateCanonicalCase(
      sampleCase({ expectationBasis: 'CORRECTION_RECORD' }),
      VALIDATION_CONTEXT
    )
    expect(issueCodes(issues)).toContain('PROVENANCE_KIND_MISMATCH')
  })

  it('负向对照：generated case 缺 parent / template 或未知引用均被拒绝', () => {
    expect(
      issueCodes(validateGeneratedCase(sampleGenerated({ parentCaseId: '' }), VALIDATION_CONTEXT))
    ).toContain('GENERATED_PARENT_MISSING')
    expect(
      issueCodes(
        validateGeneratedCase(sampleGenerated({ parentCaseId: 'raw:不存在#1' }), VALIDATION_CONTEXT)
      )
    ).toContain('GENERATED_PARENT_UNKNOWN')
    expect(
      issueCodes(
        validateGeneratedCase(sampleGenerated({ templateId: 'TPL-NOT-EXIST' }), VALIDATION_CONTEXT)
      )
    ).toContain('GENERATED_TEMPLATE_UNKNOWN')
  })

  it('负向对照：同一 (caseId,inputContext) 出现不同内容即为 DUPLICATE_CASE', () => {
    const first = sampleCase({ caseId: 'conf:dup-probe' })
    const second = sampleCase({
      caseId: 'conf:dup-probe',
      expectation: {
        kind: 'EXACT_PN',
        pn: 'GR0402J4K7TAG01',
        spec: { package_: '0402', resistance: 4700, tolerance: '±5%' }
      }
    })
    const issues = validateCorpusItems([first, second], [], {
      ...VALIDATION_CONTEXT,
      knownParentCaseIds: new Set([first.caseId, second.caseId])
    })
    expect(issueCodes(issues)).toContain('DUPLICATE_CASE')
  })

  it('inputContext 仅为预留 schema 字段：三值枚举内，且不参与运行时分支', () => {
    for (const item of [...registry.cases, ...registry.generated]) {
      expect(['FREE_TEXT_SEARCH', 'FULL_BOM_ROW', 'STRUCTURED_BOM_FIELDS']).toContain(item.inputContext)
    }
    const probeDeclarations = registry.byCaseId.get('conf:roundtrip-0402-4K7-5pct') ?? []
    expect(probeDeclarations.map((item) => item.inputContext).sort()).toEqual([
      'FREE_TEXT_SEARCH',
      'FULL_BOM_ROW'
    ])
    const probeChecks = report.crossContextDeterminism.filter(
      (item) => item.caseId === 'conf:roundtrip-0402-4K7-5pct'
    )
    expect(probeChecks).toHaveLength(1)
    expect(probeChecks[0].identical, probeChecks[0].detail).toBe(true)
    expect(probeChecks[0].executionPaths.length).toBe(2)
  })
})

describe('G01 registry / loader 与确定性', () => {
  it('registry 汇总可行且 provider 全部登记', () => {
    expect(registry.providerIds.length).toBe(DEFAULT_CORPUS_PROVIDERS.length)
    expect(registry.counts.canonical).toBeGreaterThan(0)
    expect(registry.counts.generated).toBeGreaterThan(0)
    expect(registry.counts.unresolved).toBeGreaterThan(0)
    expect(registry.counts.executionInstances).toBe(registry.executionInstances.length)
  })

  it('确定性：重复构建得到完全一致的指纹、计数与 executionId 集合', () => {
    const second = buildCorpusRegistry({
      context: getCorpusContext(),
      providers: DEFAULT_CORPUS_PROVIDERS
    })
    expect(second.deterministicKey).toBe(registry.deterministicKey)
    expect(second.counts).toEqual(registry.counts)
    expect(second.executionInstances.map((item) => item.executionId)).toEqual(
      registry.executionInstances.map((item) => item.executionId)
    )
    expect(second.issues).toEqual([])
  })

  it('不因相同 caseId 合并不同 inputContext / execution path：executionId 稳定且唯一', () => {
    const ids = registry.executionInstances.map((item) => item.executionId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const instance of registry.executionInstances) {
      expect(instance.executionId).toBe(
        `${instance.caseId}::${instance.inputContext}::${instance.executionPath}`
      )
    }
    const keys = [...registry.cases, ...registry.generated].map((item) =>
      caseKeyOf(item.caseId, item.inputContext)
    )
    expect(new Set(keys).size).toBe(keys.length)
    // 同一 caseId 跨 inputContext 时是两个独立身份
    const probeKeys = probeContextKeys()
    expect(probeKeys.length).toBe(2)
  })

  it('unresolved 与 verified 明确分离（不进入可执行用例）', () => {
    const executableCaseIds = new Set(
      [...registry.cases, ...registry.generated].map((item) => item.caseId)
    )
    // 最终统计快照（raw / verified / unresolved）
    expect(context.audit.summary.totalRows).toBe(3992)
    expect(context.audit.summary.verified).toBe(20)
    expect(context.audit.summary.unresolved).toBe(3972)
    expect(registry.unresolved.length).toBe(context.audit.summary.unresolved)
    expect(registry.unresolved.every((item) => item.basis === 'UNRESOLVED')).toBe(true)
    for (const evidence of registry.unresolved) {
      expect(evidence.reason.length, `${evidence.evidenceId} 必须有原因`).toBeGreaterThan(0)
      expect(executableCaseIds.has(`raw:${evidence.evidenceId}`)).toBe(false)
    }
    // `raw:` 用例必须恰好来自 audit 的 verified 集（不得来自 unresolved）
    const verifiedIds = new Set(context.audit.verifiedRecords.map((record) => `raw:${record.caseId}`))
    for (const item of registry.cases.filter((entry) => entry.caseId.startsWith('raw:'))) {
      expect(verifiedIds.has(item.caseId), `${item.caseId} 不在 audit verified 集`).toBe(true)
    }
    // 期望依据必须是 oracle-eligible（RAW_PN / UNRESOLVED 已被 validator 拒绝）
    for (const item of [...registry.cases, ...registry.generated]) {
      expect(
        ['FROZEN_RULE', 'CORRECTION_RECORD', 'CONFIRMED_EXPECTATION', 'DATA_AUTHORITY'],
        `${item.caseId} 依据 ${item.expectationBasis} 不可作为 oracle`
      ).toContain(item.expectationBasis)
    }
  })
})

describe('G02 migrated corpus 执行', () => {
  it('editable parserCorrectness 每行都有 canonical 身份与执行实例（无孤儿行）', () => {
    for (const item of parserCorrectnessCases) {
      const caseId = `conf:${item.slug}`
      expect(
        registry.byCaseKey.has(caseKeyOf(caseId, 'FREE_TEXT_SEARCH')),
        `${item.slug} 未进入 registry`
      ).toBe(true)
      expect(
        registry.executionInstances.some((instance) => instance.caseId === caseId),
        `${item.slug} 没有执行实例`
      ).toBe(true)
      if (item.expectation.kind === 'EXACT_PN') {
        expect(
          new Set(
            registry.executionInstances
              .filter((instance) => instance.caseId === caseId)
              .map((instance) => instance.executionPath)
          ),
          `${item.slug} EXACT_PN 未同时消费两条路径`
        ).toEqual(new Set(['RESISTOR_SPEC_MATCH', 'PART_NUMBER_RULES']))
      }
    }
    expect(registry.cases.filter((item) => item.caseId.startsWith('conf:')).length).toBe(CONFIRMED_CASES)
  })

  it('每个 execution instance 独立执行（不因 caseId 合并不同 path/context）', () => {
    // 确定性快照：EXACT_PN 用例消费两条路径，其余用例仅 SPEC_MATCH
    const allGeneratedExact = registry.generated.every((item) => item.expectation.kind === 'EXACT_PN')
    expect(allGeneratedExact).toBe(true)
    const exactCanonical = registry.cases.filter((item) => item.expectation.kind === 'EXACT_PN').length
    expect(registry.executionInstances.length).toBe(
      registry.cases.length + registry.generated.length + exactCanonical + registry.generated.length
    )
    expect(new Set(registry.executionInstances.map((item) => item.executionPath)).size).toBe(2)
    expect(report.execution.byPath.RESISTOR_SPEC_MATCH.total).toBe(
      registry.cases.length + registry.generated.length
    )
    expect(report.execution.byPath.PART_NUMBER_RULES.total).toBe(exactCanonical + registry.generated.length)
  })

  for (const observation of observations) {
    it(`${observation.executionId}`, () => {
      const item = registry.byCaseKey.get(caseKeyOf(observation.caseId, observation.inputContext))
      expect(
        observation.status,
        failureText(observation, item?.input ?? '(未注册)')
      ).toBe('PASS')
    })
  }
})

describe('统一 Corpus 报告', () => {
  it('报告计数自洽', () => {
    expect(report.execution.total).toBe(registry.executionInstances.length)
    expect(report.execution.pass + report.execution.fail).toBe(report.execution.total)
    expect(report.caseKinds.canonicalTotal).toBe(registry.cases.length)
    expect(report.caseKinds.generated).toBe(registry.generated.length)
    expect(
      report.caseKinds.evidenceBacked +
        report.caseKinds.confirmedExpectation +
        report.caseKinds.manualRegression
    ).toBe(report.caseKinds.canonicalTotal)
    expect(report.registry.issues).toBe(0)
    expect(report.crossContextDeterminism.length).toBeGreaterThan(0)
    expect(report.crossContextDeterminism.every((item) => item.identical)).toBe(true)
  })

  it('写出报告产物并复核执行结果', () => {
    const outPath = fixtureOut('pn-corpus-report.json')
    writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8')
    console.log(formatCorpusReport(report))
    console.log(`语料治理报告 JSON -> ${outPath}`)
    expect(report.execution.failures).toEqual([])
    expect(report.execution.fail).toBe(0)
  })
})

/** governance-schema-probe 的两个身份键（同 caseId、不同 inputContext） */
function probeContextKeys(): string[] {
  return (registry.byCaseId.get('conf:roundtrip-0402-4K7-5pct') ?? []).map((item) =>
    caseKeyOf(item.caseId, item.inputContext)
  )
}
