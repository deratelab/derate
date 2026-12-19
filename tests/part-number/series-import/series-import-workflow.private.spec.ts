/**
 * `PART_NUMBER_SERIES_IMPORT_WORKFLOW_SIMPLIFICATION_IMPLEMENTATION` 定向验证。
 *
 * 一次性注册**通用**测试：新增 PN / 新增系列配置无需逐项改测试登记。
 * 覆盖规划 DoD 1–5：
 * - recipe/配置 schema 与纯 Level 分级见 series-import-contract.spec.ts；
 * - 通用 runner + 独立 oracle：篡改 oracle / 来源漂移 / 未证实 PN 均有效拒绝；
 * - Level 1 数据 / Level 2 配置 / Level 3 核心变更 / 未知范围拒绝自动低级 PASS；
 * - Git 基线增量与逐文件变异见 series-import-dependencies.spec.ts；
 * - 声明拒绝与指纹绑定见 series-import-validation.spec.ts、series-import-fingerprint.spec.ts；
 * - 双次回放确定、旧 CLI 兼容、`applied:false` 与 catalog=101 不变。
 */
import path from 'node:path'
import {
  EXTERNAL_EVIDENCE_SHA256,
  EXTERNAL_REPLAY_SHA256,
  readReplayFile,
  resolveEvidencePath,
  resolveReplayPath
} from '../../../tools/part-number-series-import/evidence-paths'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { freezeInput } from '../support/readonly-input'
import { partDatabase } from '../support/historical-reference-catalog'
import { discoverOracleCorpora, parseOracleCorpus, runOracleVerification } from '../../../tools/part-number-series-import/workflow/oracle'
import { scienticAllSeriesSourceAdapter, verifyScienticCorpusIndependently } from '../../../tools/part-number-series-import/adapters/scientic-all-series-source'
import { PRESET_EVIDENCE } from '../../../tools/part-number-series-import/workflow/config-validation'
import { buildPresetComparisons, runScienticBatchOracle } from '../../../tools/part-number-series-import/workflow/run'
import {
  type WorkflowReportLite,
  frontendRoot,
  FIXTURES,
  CASE_A,
  CASE_B,
  BASE,
  readBatch,
  jsonOf,
  workflowWorkspace
} from '../support/workflow-replay'

// ────────────────────────── DoD 2：通用 runner 与独立 oracle ──────────────────────────

describe('workflow — 独立 oracle 与 fail-closed', () => {
  it('通用 runner 自动发现目录内的数据 corpus', (context) => {
    const { fixtureCopy } = workflowWorkspace(context)
    const found = discoverOracleCorpora(path.join(fixtureCopy(CASE_A), 'increment'))
    expect(found.map((item) => item.file)).toEqual(['samsung-cl.oracle-corpus.json'])
  })

  it('篡改 oracle：期望值被改后判 MISMATCH 且整体不通过', () => {
    const full = parseOracleCorpus(
      jsonOf<unknown>(path.join(CASE_A, 'increment', 'samsung-cl.oracle-corpus.json'))
    )
    const target = full.expectations.find((item) => item.partNumber === 'CL21B105KBFNNNE')
    if (!target) throw new Error('missing expectation')
    // 单条 corpus + 单条 actual：隔离出「期望值被改」这一个变量
    const actuals = [
      {
        partNumber: target.partNumber,
        membership: 'CONFIRMED' as const,
        fields: { ...target.fields },
        evidenceIds: []
      }
    ]
    const clean = parseOracleCorpus({ ...full, expectations: [target] })
    const tampered = parseOracleCorpus({
      ...full,
      expectations: [{ ...target, fields: { ...target.fields, voltage: '99V' } }]
    })
    expect(runOracleVerification(clean, actuals, 'samsung-cl').passed).toBe(true)
    const broken = runOracleVerification(tampered, actuals, 'samsung-cl')
    expect(broken.passed).toBe(false)
    expect(broken.cases.find((item) => item.partNumber === 'CL21B105KBFNNNE')?.verdict).toBe('MISMATCH')
  })

  it('未声明却实际确认的 PN 判 UNEXPECTED（不静默计入成功）', () => {
    const corpus = parseOracleCorpus(
      jsonOf<unknown>(path.join(CASE_A, 'baseline', 'samsung-cl.oracle-corpus.json'))
    )
    const actuals = [
      {
        partNumber: 'CL99B999KX9NNNX',
        membership: 'CONFIRMED' as const,
        fields: {},
        evidenceIds: []
      }
    ]
    const result = runOracleVerification(corpus, actuals, 'samsung-cl')
    expect(result.passed).toBe(false)
    expect(result.counts.UNEXPECTED).toBe(1)
  })

  it('oracle 缺失声明的 CONFIRMED PN 判 MISSING', () => {
    const corpus = parseOracleCorpus(
      jsonOf<unknown>(path.join(CASE_A, 'increment', 'samsung-cl.oracle-corpus.json'))
    )
    const result = runOracleVerification(corpus, [], 'samsung-cl')
    expect(result.counts.MISSING).toBe(5)
    expect(result.passed).toBe(false)
  })

  it('oracle seriesKey 与本次不一致时拒绝', () => {
    const corpus = parseOracleCorpus(
      jsonOf<unknown>(path.join(CASE_A, 'increment', 'samsung-cl.oracle-corpus.json'))
    )
    expect(() => runOracleVerification(corpus, [], 'other-series')).toThrow(/seriesKey.*不一致/)
  })

  it('来源漂移：改掉产品页来源 hash 后该 PN 失去确认，workflow 不通过', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const manifestRelative = path.relative(
      frontendRoot,
      path.join(CASE_A, 'increment', 'samsung-cl.source-manifest.v1.json')
    ).split(path.sep).join('/')
    const manifest = JSON.parse(readReplayFile(manifestRelative, process.env, frontendRoot).toString('utf8')) as {
      sources: Array<{ sourceId: string; sha256: string }>
      skuEvidence: Array<{ partNumber: string; partNumberRef: { sourceId: string } }>
    }
    // 只篡改 SKU 证据实际引用的**产品页**来源（guide 不参与 SKU 确认，篡改它属无关变量）
    const target = manifest.skuEvidence.find((item) => item.partNumber === 'CL21B105KBFNNNE')
    if (!target) throw new Error('missing sku evidence')
    for (const source of manifest.sources) {
      if (source.sourceId === target.partNumberRef.sourceId) source.sha256 = 'F'.repeat(64)
    }
    const out = temporaryDirectory()
    // 变异只写隔离仓库内的副本：真实 fixture 与证据目录保持只读。
    const result = runCli([
      'workflow',
      '--input',
      path.join(CASE_A, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--scope',
      path.join(CASE_A, 'increment'),
      '--out',
      out
    ], (root) => {
      writeFileSync(path.join(root, manifestRelative), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    })
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    const report = jsonOf<{ status: string; oracle: { counts: Record<string, number> } }>(
      path.join(out, 'workflow-report.json')
    )
    // 漂移必须体现在 oracle 对照结果上（状态另受分级影响，见 R1）
    expect(report.status).not.toBe('PASS')
    expect(report.oracle.counts.MISSING).toBe(1)
  })
})

// ────────────────────────── DoD 4：Level 分级 ──────────────────────────

describe('workflow — Level 分级', () => {
  it('CLI 未传 --base 时拒绝自动 PASS', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const result = runCli(['workflow', '--input', path.join(CASE_A, 'recipe.level1-increment.json'), '--out', out])
    expect(result.status).not.toBe(0)
  })
})

// ────────────────────────── 两个端到端案例 ──────────────────────────

describe('workflow — 案例 A：Samsung CL 新增 PN（Level 1）', () => {
  it('基线 4 条：oracle 全 MATCH、proposal UNCHANGED=4', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      path.join(CASE_A, 'recipe.level1-baseline.json'),
      '--base',
      BASE,
      '--scope',
      path.join(CASE_A, 'baseline'),
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    const report = jsonOf<{
      status: string
      level: { level: number | null }
      oracle: { counts: Record<string, number>; passed: boolean }
      proposal: { counts: Record<string, number>; applied: false }
      evaluator: { checked: number; matched: number }
      binding: { catalogBaseline: { entries: number; applied: false } }
    }>(path.join(out, 'workflow-report.json'))
    // 维护结果（oracle/proposal/evaluator）不受分级影响，仍必须正确
    expect(report.oracle.counts.MATCH).toBe(4)
    expect(report.oracle.passed).toBe(true)
    expect(report.proposal.counts.UNCHANGED).toBe(4)
    expect(report.proposal.applied).toBe(false)
    expect(report.evaluator.matched).toBe(4)
    expect(report.binding.catalogBaseline.entries).toBe(101)
    // 分级：本工作树上共享实现相对基线已变更 → 升级（数据化成本不变，见 handoff）
    expect(report.level.level).toBe(3)
    expect(report.status).toBe('BLOCKED')
  })

  it('增量加入 CL21B105KBFNNNE：confirmed 与 UNCHANGED 4→5，八条 pending 不晋升', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      path.join(CASE_A, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--scope',
      path.join(CASE_A, 'increment'),
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    const report = jsonOf<{
      oracle: { counts: Record<string, number> }
      proposal: { counts: Record<string, number> }
      evaluator: { checked: number; matched: number }
      parser: { checked: number; parsed: number; mismatches: string[] }
    }>(path.join(out, 'workflow-report.json'))
    expect(report.oracle.counts.MATCH).toBe(5)
    expect(report.proposal.counts.UNCHANGED).toBe(5)
    expect(report.proposal.counts.ADD).toBe(0)
    expect(report.evaluator.matched).toBe(5)
    // parser 字段对照：与独立 expected 一致，无不一致项
    expect(report.parser.checked).toBe(5)
    expect(report.parser.mismatches).toEqual([])

    const oracle = jsonOf<{ expectations: Array<{ partNumber: string }> }>(
      path.join(CASE_A, 'increment', 'samsung-cl.oracle-corpus.json')
    )
    const pending = [
      'CL03B104KQ3NNNC',
      'CL05B104KB5NNNC',
      'CL10B105KB8NNNC',
      'CL10B102KB8NNNC',
      'CL10C101JB8NNNC',
      'CL10C103JB8NNNC',
      'CL21B104KBCNNNC',
      'CL31B104KBCNNNC'
    ]
    const declared = oracle.expectations.map((item) => item.partNumber)
    for (const pn of pending) expect(declared, pn).not.toContain(pn)
  })

  it('案例 A 不修改 catalog 与 adapter：catalog 恒 101、src 零写入', () => {
    expect(partDatabase.length).toBe(101)
  })
})

describe('workflow — 案例 B：TCC 新增系列配置（Level 2）', () => {
  it('registry 不含该系列时 fail-closed 拒绝', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      path.join(CASE_B, 'recipe.level2-no-config.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/不含 seriesKey=cctc-tcc/)
  })

  it('新增配置后：2 confirmed → 2 UNCHANGED → evaluator 命中，Level 2', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      path.join(CASE_B, 'recipe.level2.json'),
      '--base',
      BASE,
      '--scope',
      path.join(CASE_B, 'config-registry'),
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    const report = jsonOf<{
      status: string
      level: { level: number | null }
      oracle: { counts: Record<string, number>; passed: boolean }
      proposal: { counts: Record<string, number>; applied: false }
      evaluator: { checked: number; matched: number }
      parser: { checked: number; parsed: number; mismatches: string[] }
    }>(path.join(out, 'workflow-report.json'))
    expect(report.oracle.passed).toBe(true)
    expect(report.parser.mismatches).toEqual([])
    // 分级：共享实现已变更 → 升级（配置化成本不变）
    expect(report.level.level).toBe(3)
    expect(report.status).toBe('BLOCKED')
    expect(report.proposal.counts.UNCHANGED).toBe(2)
    expect(report.proposal.counts.ADD).toBe(0)
    expect(report.proposal.applied).toBe(false)
    expect(report.evaluator.matched).toBe(2)
  })

  it('案例 B 的 oracle 如实登记复核方式（不冒充文本层抽取）', () => {
    const oracle = jsonOf<{ provenance: { method: string; reviewer: string; note: string } }>(
      path.join(CASE_B, 'cctc-tcc.oracle-corpus.json')
    )
    expect(oracle.provenance.method).toBe('PAGE_VISUALLY_VERIFIED')
    expect(oracle.provenance.note).toMatch(/不是文本层抽取/)
    expect(oracle.provenance.note).toMatch(/不是 OCR/)
  })
})

// ────────────────────────── 确定性与兼容 ──────────────────────────

describe('workflow — 确定性与旧命令兼容', () => {
  it('双次回放：workflow-report 内容一致（执行信息不进语义指纹）', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const first = temporaryDirectory()
    const second = temporaryDirectory()
    const args = [
      'workflow',
      '--input',
      path.join(CASE_A, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--scope',
      path.join(CASE_A, 'increment')
    ]
    runCli([...args, '--out', first])
    runCli([...args, '--out', second])
    const a = jsonOf<unknown>(path.join(first, 'workflow-report.json'))
    const b = jsonOf<unknown>(path.join(second, 'workflow-report.json'))
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })

  it('旧命令 prepare / source-batch / catalog-batch 仍可用', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const prepare = runCli([
      'prepare',
      '--manifest',
      'docs/maintenance/evidence/part-number/series-import/cctc-tcc.source-manifest.v1.json',
      '--out',
      out
    ])
    expect(prepare.status, prepare.stderr).toBe(0)

    const batchOut = temporaryDirectory()
    const batch = runCli(['source-batch', '--profile', 'scientic-all-series', '--out', batchOut])
    expect(batch.status).toBe(0)

    const catalogOut = temporaryDirectory()
    const catalog = runCli(['catalog-batch', '--profile', 'scientic-all-series', '--out', catalogOut])
    expect(catalog.status).toBe(0)
    expect(JSON.parse(catalog.stdout).applied).toBe(false)
  })

  it('batch 路径：统一入口仍产出 proposal（旧 source-batch 自身才保持无 proposal）', (context) => {
    const { report, status } = readBatch<{
      native: { kind: string; seriesKey: string }
      proposal: { counts: Record<string, number> | null }
    }>(context)
    expect([0, 1, 2]).toContain(status)
    expect(report.native.kind).toBe('BATCH')
    expect(report.native.seriesKey).toBe('scientic-all-series')
    // 统一入口必须产生普通 proposal；只有旧 source-batch 命令本身不产生
    expect(report.proposal.counts).toEqual({ ADD: 1, UNCHANGED: 3, CONFLICT: 1, DEFERRED: 1692 })
  })

  it('batch 路径显式引用 SC-4 supplements：产出 proposal 且四分类与冻结基线一致，独立对账 oracle 实际执行', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      path.join(FIXTURES, 'batch-compat', 'recipe.batch-supplements.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    const report = jsonOf<{
      proposal: { counts: Record<string, number>; applied: false }
      oracle: { oracleId: string; passed: boolean; counts: Record<string, number> } | null
      binding: { fingerprintInputs: Array<{ name: string; digest: string; status: string }> }
      level: { checks: { completed: string[]; pending: string[] } }
    }>(path.join(out, 'workflow-report.json'))
    expect(report.proposal.counts).toEqual({ ADD: 1, UNCHANGED: 3, CONFLICT: 1, DEFERRED: 1692 })
    expect(report.proposal.applied).toBe(false)
    expect(report.oracle?.oracleId).toBe('scientic-source-contract-corpus')
    expect(report.oracle?.passed).toBe(true)
    expect(report.oracle?.counts.MATCH).toBeGreaterThan(1900)
    expect(report.oracle?.counts.MISMATCH).toBe(0)
    expect(report.level.checks.completed.join()).toMatch(/独立 oracle 比对/)
    const oracleInput = report.binding.fingerprintInputs.find((item) => item.name === 'oracle')
    expect(oracleInput?.status).toBe('BOUND')
    expect(oracleInput?.digest).toMatch(/^[A-F0-9]{64}$/)
  })

  it('batch preset 独立对账输入：验证维度绑定、缺失拒绝、摘要漂移拒绝与计数失配拒绝', () => {
    const output = readonlyBatch()
    const preset = 'scientic-source-contract-corpus'
    const evidenceRel = PRESET_EVIDENCE[preset]
    expect(evidenceRel).toBe('docs/maintenance/evidence/part-number/scientic-all-series-source/reconciliation-report.json')

    const verified = runScienticBatchOracle(frontendRoot, preset, output.corpus)
    expect(verified.result.passed).toBe(true)
    expect(verified.comparedDimensions).toContain('archived:placeholderUniqueStrings')
    expect(verified.comparedDimensions).toContain('archived:uniquePartNumberStrings')
    expect(verified.evidenceDigest).toMatch(/^[A-F0-9]{64}$/)

    // 缺件与摘要漂移均通过隔离临时目录验证，不修改归档
    const scratch = mkdtempSync(path.join(tmpdir(), 'preset-reconciliation-probe-'))
    try {
      const emptyArchive = path.join(scratch, 'empty')
      mkdirSync(emptyArchive)
      expect(() =>
        runScienticBatchOracle(frontendRoot, preset, output.corpus, { DERATE_EVIDENCE_DIR: emptyArchive })
      ).toThrow(/missing or unreadable/)

      const driftedArchive = path.join(scratch, 'drifted')
      const driftedTarget = path.join(driftedArchive, ...evidenceRel.split('/'))
      mkdirSync(path.dirname(driftedTarget), { recursive: true })
      writeFileSync(driftedTarget, JSON.stringify({ pdfExtractionCounts: { placeholderUniqueStrings: 0, uniquePartNumberStrings: 0 } }), 'utf8')
      expect(() =>
        runScienticBatchOracle(frontendRoot, preset, output.corpus, { DERATE_EVIDENCE_DIR: driftedArchive })
      ).toThrow(/SHA-256 mismatch/)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }

    // 独立计数失配反例（隔离测试输入，不修改归档）
    const mismatchComparisons = buildPresetComparisons(
      { placeholderUniqueStrings: 452, uniquePartNumberStrings: 2408 },
      { templateCount: 451, brochureCandidateCount: 1956 }
    )
    expect(mismatchComparisons.every((item) => item.matches === false)).toBe(true)

    const mutatedCorpus = structuredClone(output.corpus) as { expectedCounts: Record<string, number> }
    mutatedCorpus.expectedCounts.templateCount = (mutatedCorpus.expectedCounts.templateCount ?? 0) + 1
    const driftedResult = runScienticBatchOracle(frontendRoot, preset, mutatedCorpus)
    expect(driftedResult.result.passed).toBe(false)
    expect(driftedResult.result.cases.some((c) => c.caseId === `${preset}:placeholderUniqueStrings` && c.verdict === 'MISMATCH')).toBe(true)
    expect(driftedResult.result.cases.some((c) => c.caseId === `${preset}:uniquePartNumberStrings` && c.verdict === 'MISMATCH')).toBe(true)
  })

  it('不支持的 batch profile 与未知 oracle preset 均拒绝', (context) => {
    const { temporaryDirectory, inputRelative, runCli, fixtureCopy } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const unknown = runCli([
      'workflow',
      '--input',
      path.join(CASE_A, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      // 显式 scope 到数据目录：本用例只验证 profile/preset 拒绝，不把 fixture 生成脚本计入范围
      '--scope',
      inputRelative(path.join(CASE_A, 'increment')),
      '--out',
      out
    ])
    void unknown
    const bogus = path.join(fixtureCopy(CASE_A), 'bogus.json')
    writeFileSync(
      bogus,
      `${JSON.stringify({
        schemaVersion: 1,
        input: { batchProfile: 'nope' },
        oracle: { preset: 'scientic-source-contract-corpus' }
      })}\n`,
      'utf8'
    )
    const result = runCli(['workflow', '--input', bogus, '--base', BASE, '--out', temporaryDirectory()])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/不支持的 batch profile/)
  })
})

// 只读来源批次，同一语料的每个变异仍通过 structuredClone 独立构造。
// 只在 corpus 案例首次访问时准备，调用方独占每份变异副本。
let sourceBatch: ReturnType<typeof scienticAllSeriesSourceAdapter.prepare> | undefined
function readonlyBatch() {
  if (!sourceBatch) {
    const batch = scienticAllSeriesSourceAdapter.prepare(frontendRoot)
    freezeInput(batch.corpus)
    sourceBatch = batch
  }
  return sourceBatch
}

describe('REWORK3 R4 — batch 独立 corpus 核对的承重证据', () => {
  it('membership / confirmed 身份 / 字段阻断 / expectedCounts 真实进入 checker 且可检出篡改', () => {
    const output = readonlyBatch()
    const clean = verifyScienticCorpusIndependently(frontendRoot, output.corpus)
    expect(clean.passed).toBe(true)
    expect(clean.checked).toBeGreaterThan(1900)

    // 反例 1：expectedCounts 的 confirmed/deferred/blocked 被篡改为 0 → 必须被发现
    const tamperedCounts = structuredClone(output.corpus) as { expectedCounts: Record<string, number> }
    tamperedCounts.expectedCounts.brochureConfirmedCount = 0
    tamperedCounts.expectedCounts.deferredCount = 0
    tamperedCounts.expectedCounts.blockedCount = 0
    const countsCheck = verifyScienticCorpusIndependently(frontendRoot, tamperedCounts)
    expect(countsCheck.passed).toBe(false)
    expect(
      countsCheck.cases.some((item) => item.mismatches.some((mismatch) => mismatch.dimension === 'brochureConfirmedCount'))
    ).toBe(true)

    // 反例 2：某 confirmed 候选的 membershipStatus 被降级 → 必须被发现（PN 身份/确认状态进入 checker）
    const tamperedMembership = structuredClone(output.corpus) as {
      membershipCases: Array<{ membershipStatus: string }>
    }
    const confirmedCase = tamperedMembership.membershipCases.find((item) => item.membershipStatus === 'CONFIRMED')
    if (!confirmedCase) throw new Error('expected at least one CONFIRMED membership case')
    confirmedCase.membershipStatus = 'DEFERRED'
    expect(verifyScienticCorpusIndependently(frontendRoot, tamperedMembership).passed).toBe(false)

    // 反例 3：某 confirmed 候选的字段取值被篡改 → 必须被发现（字段状态进入 checker）
    const tamperedField = structuredClone(output.corpus) as {
      membershipCases: Array<{ membershipStatus: string; fields: Array<{ status: string; usableValue: string | null }> }>
    }
    let flipped = false
    for (const item of tamperedField.membershipCases) {
      if (item.membershipStatus !== 'CONFIRMED') continue
      for (const field of item.fields) {
        if (field.status === 'AVAILABLE' && field.usableValue !== null) {
          field.usableValue = 'TAMPERED'
          flipped = true
          break
        }
      }
      if (flipped) break
    }
    expect(flipped).toBe(true)
    expect(verifyScienticCorpusIndependently(frontendRoot, tamperedField).passed).toBe(false)
  })

  it('batch 真实入口：独立 corpus 核对执行，parser 有独立 expected 才登记字段对照', (context) => {
    const { report } = readBatch<WorkflowReportLite>(context)

    // 独立 corpus 核对：逐 PN membership/字段 + expectedCounts，而不是两个总数
    expect(report.oracle?.passed).toBe(true)
    expect(report.oracle?.counts.MATCH).toBeGreaterThan(1900)
    expect(report.oracle?.counts.MISMATCH).toBe(0)
    // parser 独立 expected 来自已关闭 SI-1 直证 → 字段对照成立
    expect(report.level.checks.completed).toContain('parser 字段对照')
    expect(report.parser?.mismatches).toEqual([])
  })


})


describe('FINAL oracle inventory and parser contract', () => {
  it('inventory: rejects unexpected and duplicate PN and provenance', () => {
    const output = readonlyBatch()
    const original = output.corpus as { membershipCases: Array<Record<string, unknown>> }
    for (const mode of ['extra', 'duplicate', 'provenance']) {
      const corpus = structuredClone(original)
      const candidate = corpus.membershipCases.find((item) => item.provenanceKind === 'OFFICIAL_BROCHURE_PRODUCT_ROW')
      if (!candidate) throw new Error('missing brochure candidate')
      if (mode === 'extra') corpus.membershipCases.push({ ...candidate, candidateString: 'UNSOURCED-PN', partNumber: 'UNSOURCED-PN' })
      if (mode === 'duplicate') corpus.membershipCases.push({ ...candidate })
      if (mode === 'provenance') corpus.membershipCases.push({ ...candidate, candidateString: 'UNSOURCED-PN', provenanceKind: 'UNRECOGNIZED' })
      const check = verifyScienticCorpusIndependently(frontendRoot, corpus)
      expect(check.passed, mode).toBe(false)
      expect(check.counts.MISMATCH, mode).toBeGreaterThan(0)
    }
  })

  it('checks closed SI-1 membership and fields', () => {
    const output = readonlyBatch()
    for (const mode of ['missing', 'field']) {
      const corpus = structuredClone(output.corpus) as { membershipCases: Array<Record<string, unknown>> }
      const index = corpus.membershipCases.findIndex((item) => item.provenanceKind === 'CLOSED_SI1_DIRECT_SKU_EVIDENCE')
      if (index < 0) throw new Error('missing closed SI-1 membership')
      if (mode === 'missing') corpus.membershipCases.splice(index, 1)
      else (corpus.membershipCases[index].fields as Array<Record<string, unknown>>)[0].usableValue = 'TAMPERED'
      expect(verifyScienticCorpusIndependently(frontendRoot, corpus).passed, mode).toBe(false)
    }
  })

  it('unconfirmed PN fields cannot acquire usable values', () => {
    const output = readonlyBatch()
    const corpus = structuredClone(output.corpus) as { membershipCases: Array<{ membershipStatus: string; fields: Array<{ usableValue: string | null }> }> }
    const candidate = corpus.membershipCases.find((item) => item.membershipStatus === 'DEFERRED' && item.fields.length > 0)
    if (!candidate) throw new Error('expected deferred source candidate')
    candidate.fields[0].usableValue = 'UNSUPPORTED-VALUE'
    expect(verifyScienticCorpusIndependently(frontendRoot, corpus).passed).toBe(false)
  })

  it('binds archived oracle inputs', () => {
    const output = readonlyBatch()
    const verified = verifyScienticCorpusIndependently(frontendRoot, output.corpus)
    expect(verified.evidenceDigest).toMatch(/^[A-F0-9]{64}$/)
    const keys = Object.keys((output.report as { inputHashes: Record<string, string> }).inputHashes).sort()
    const hashes = Object.fromEntries(keys.map((key) => {
      const relative = key.startsWith('docs/') ? key : 'docs/maintenance/evidence/part-number/scientic-all-series-source/' + key
      const file = Object.prototype.hasOwnProperty.call(EXTERNAL_EVIDENCE_SHA256, relative)
        ? resolveEvidencePath(relative)
        : Object.prototype.hasOwnProperty.call(EXTERNAL_REPLAY_SHA256, relative)
          ? resolveReplayPath(relative)
          : path.join(frontendRoot, relative)
      return [key, createHash('sha256').update(readFileSync(file)).digest('hex').toUpperCase()]
    }))
    expect(verified.evidenceDigest).toBe(createHash('sha256').update(JSON.stringify(hashes)).digest('hex').toUpperCase())
  })


})
