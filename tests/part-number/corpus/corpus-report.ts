/**
 * 统一 Corpus Report（当前样本与来源验证）。
 *
 * 报告把 raw evidence / verified / unresolved / canonical case / generated case /
 * execution instance 汇总为可复核产物，并保持各部分分离。
 */
import type { AuditSummary } from '../audit/types'
import type {
  CanonicalCase,
  ExecutionPath,
  ExpectationBasis,
  GeneratedCase,
  InputContext,
  ProvenanceModel
} from './case-schema'
import { executionIdOf } from './case-schema'
import type { CorpusRegistry } from './registry'
import type { RawManifestVerification } from './raw-manifest'
import { RAW_EVIDENCE_MANIFEST, manifestRoleTotals } from './raw-manifest'
import type { ExecutionObservation } from './runner'

/** 报告输入 */
export interface CorpusReportInput {
  registry: CorpusRegistry
  raw: RawManifestVerification
  auditSummary: AuditSummary
  /** 代表 PN（由代表集导出，属报告维度，不进入 case tags） */
  representativePns: string[]
  execution: ExecutionObservation[]
  generatedAt?: string
}

/** 跨 inputContext 一致性（用于证明本阶段不实施 inputContext runtime） */
export interface CrossContextDeterminism {
  caseId: string
  contexts: InputContext[]
  executionPaths: ExecutionPath[]
  identical: boolean
  detail: string
}

/** 报告结构 */
export interface CorpusReport {
  generatedAt: string
  deterministicKey: string
  manifestFingerprint: string
  rawEvidence: {
    entries: Array<{
      source: string
      file: string
      role: string
      sha256: string
      bytes: number
      records: number
      verified: boolean
    }>
    totalRecords: number
    roleTotals: { rawEvidence: number; correctionRecord: number }
    issues: string[]
  }
  evidence: {
    totalRecords: number
    verifiedRecords: number
    unresolvedRecords: number
    verifiedPns: number
    distinctPns: number
    byClassification: Record<string, number>
    byBasis: Record<string, number>
    productDecisions: number
  }
  registry: {
    providerIds: string[]
    counts: CorpusRegistry['counts']
    issues: number
    issueDetails: Array<{ code: string; caseId: string; field: string; message: string }>
    /** 代表 PN（报告维度；case tags 不含该维度以保持 case 为记录的纯函数） */
    representativePns: string[]
    representativePnCount: number
  }
  caseKinds: {
    evidenceBacked: number
    confirmedExpectation: number
    manualRegression: number
    canonicalTotal: number
    generated: number
    byIdPrefix: Record<string, number>
    byInputContext: Record<string, number>
    byBasisCanonical: Record<string, number>
    byBasisGenerated: Record<string, number>
    byProvenanceKind: Record<string, number>
    byTag: Record<string, number>
    byIntroducedBy: Record<string, number>
  }
  execution: {
    total: number
    pass: number
    fail: number
    byPath: Record<string, { total: number; pass: number; fail: number }>
    byCaseKind: Record<string, number>
    failures: Array<{
      executionId: string
      caseId: string
      executionPath: string
      expected: string
      actual: string
      message: string
    }>
  }
  crossContextDeterminism: CrossContextDeterminism[]
  /** generated case 完整性（parent / template 引用） */
  generatedIntegrity: {
    total: number
    withParent: number
    withTemplate: number
    distinctTemplates: number
    distinctParents: number
  }
  unresolvedSamples: Array<{ evidenceId: string; classification: string; reason: string }>
}

/** 计数工具 */
function tally<T extends string>(values: T[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const value of values) out[value] = (out[value] ?? 0) + 1
  return out
}

function idPrefixOf(caseId: string): string {
  const index = caseId.indexOf(':')
  return index > 0 ? caseId.slice(0, index) : '(none)'
}

function provenanceKindOf(item: CanonicalCase | GeneratedCase): string {
  const provenance: ProvenanceModel = item.provenance
  return provenance.kind
}

/** 构建报告 */
export function buildCorpusReport(input: CorpusReportInput): CorpusReport {
  const { registry, raw, execution } = input
  const generatedAt = input.generatedAt ?? new Date().toISOString()

  const all = [...registry.cases, ...registry.generated]
  const observedBySource = new Map(raw.observed.map((item) => [item.source, item]))

  // 跨 inputContext 一致性：同一 caseId 在不同 inputContext 下必须给出完全一致的结果
  const byCaseId = new Map<string, ExecutionObservation[]>()
  for (const observation of execution) {
    const list = byCaseId.get(observation.caseId) ?? []
    list.push(observation)
    byCaseId.set(observation.caseId, list)
  }
  const crossContextDeterminism: CrossContextDeterminism[] = []
  for (const [caseId, observations] of byCaseId) {
    const contexts = [...new Set(observations.map((item) => item.inputContext))].sort()
    if (contexts.length <= 1) continue
    const paths = [...new Set(observations.map((item) => item.executionPath))].sort()
    let identical = true
    const details: string[] = []
    for (const path of paths) {
      const signatures = contexts.map((context) => {
        const match = observations.find(
          (item) => item.executionPath === path && item.inputContext === context
        )
        return match ? `${match.status}:${match.expected}->${match.actual}` : '(缺失)'
      })
      if (new Set(signatures).size !== 1) identical = false
      details.push(`${path}=[${signatures.join(' , ')}]`)
    }
    crossContextDeterminism.push({
      caseId,
      contexts,
      executionPaths: paths,
      identical,
      detail: details.join(' ')
    })
  }

  const byPath: Record<string, { total: number; pass: number; fail: number }> = {}
  for (const observation of execution) {
    const bucket = byPath[observation.executionPath] ?? { total: 0, pass: 0, fail: 0 }
    bucket.total += 1
    if (observation.status === 'PASS') bucket.pass += 1
    else bucket.fail += 1
    byPath[observation.executionPath] = bucket
  }

  const byCaseKind: Record<string, number> = {}
  for (const observation of execution) {
    const bucket = `${observation.kind}:${observation.executionPath}`
    byCaseKind[bucket] = (byCaseKind[bucket] ?? 0) + 1
  }

  const failures = execution
    .filter((item) => item.status === 'FAIL')
    .map((item) => ({
      executionId: item.executionId,
      caseId: item.caseId,
      executionPath: item.executionPath,
      expected: item.expected,
      actual: item.actual,
      message: item.message
    }))

  const roleTotals = manifestRoleTotals()

  return {
    generatedAt,
    deterministicKey: registry.deterministicKey,
    manifestFingerprint: raw.manifestFingerprint,
    rawEvidence: {
      entries: RAW_EVIDENCE_MANIFEST.map((entry) => {
        const observed = observedBySource.get(entry.source)
        return {
          source: entry.source,
          file: entry.file,
          role: entry.role,
          sha256: observed?.sha256 ?? entry.sha256,
          bytes: observed?.bytes ?? entry.bytes,
          records: observed?.records ?? entry.records,
          verified:
            observed !== undefined &&
            observed.sha256 === entry.sha256 &&
            observed.bytes === entry.bytes &&
            observed.records === entry.records
        }
      }),
      totalRecords: raw.totalRecords,
      roleTotals,
      issues: raw.issues
    },
    evidence: {
      totalRecords: raw.totalRecords,
      verifiedRecords: input.auditSummary.verified,
      unresolvedRecords: input.auditSummary.unresolved,
      verifiedPns: input.auditSummary.verifiedDistinctPns,
      distinctPns: input.auditSummary.distinctPns,
      byClassification: { ...input.auditSummary.byClassification },
      byBasis: { ...input.auditSummary.byBasis },
      productDecisions: input.auditSummary.productDecisions.length
    },
    registry: {
      providerIds: registry.providerIds,
      counts: registry.counts,
      issues: registry.issues.length,
      issueDetails: registry.issues.map((issue) => ({
        code: issue.code,
        caseId: issue.caseId,
        field: issue.field,
        message: issue.message
      })),
      representativePns: [...input.representativePns].sort(),
      representativePnCount: input.representativePns.length
    },
    caseKinds: {
      evidenceBacked: registry.cases.filter((item) => idPrefixOf(item.caseId) === 'raw').length,
      confirmedExpectation: registry.cases.filter((item) => idPrefixOf(item.caseId) === 'conf').length,
      manualRegression: registry.cases.filter((item) => idPrefixOf(item.caseId) === 'reg').length,
      canonicalTotal: registry.cases.length,
      generated: registry.generated.length,
      byIdPrefix: tally(all.map((item) => idPrefixOf(item.caseId))),
      byInputContext: tally(all.map((item) => item.inputContext)),
      byBasisCanonical: tally(
        registry.cases.map((item) => item.expectationBasis as ExpectationBasis)
      ),
      byBasisGenerated: tally(
        registry.generated.map((item) => item.expectationBasis as ExpectationBasis)
      ),
      byProvenanceKind: tally(all.map((item) => provenanceKindOf(item))),
      byTag: tally(all.flatMap((item) => item.tags.map((tag) => String(tag)))),
      byIntroducedBy: tally(all.map((item) => String(item.introducedBy)))
    },
    execution: {
      total: execution.length,
      pass: execution.filter((item) => item.status === 'PASS').length,
      fail: failures.length,
      byPath,
      byCaseKind,
      failures
    },
    crossContextDeterminism,
    generatedIntegrity: {
      total: registry.generated.length,
      withParent: registry.generated.filter((item) => item.parentCaseId.length > 0).length,
      withTemplate: registry.generated.filter((item) => item.templateId.length > 0).length,
      distinctTemplates: new Set(registry.generated.map((item) => item.templateId)).size,
      distinctParents: new Set(registry.generated.map((item) => item.parentCaseId)).size
    },
    unresolvedSamples: registry.unresolved.slice(0, 10).map((item) => ({
      evidenceId: item.evidenceId,
      classification: item.classification,
      reason: item.reason
    }))
  }
}

/** 稳定 executionId（供报告与用例引用） */
export function executionIdFor(
  caseId: string,
  inputContext: InputContext,
  path: ExecutionPath
): string {
  return executionIdOf(caseId, inputContext, path)
}

/** 文本化报告 */
export function formatCorpusReport(report: CorpusReport): string {
  const lines: string[] = []
  lines.push('========== 料号测试语料治理报告（G01/G02/G03）==========')
  lines.push(`生成时间: ${report.generatedAt}`)
  lines.push(`语料确定性指纹: ${report.deterministicKey}`)
  lines.push(`raw manifest 指纹: ${report.manifestFingerprint}`)
  lines.push(
    `raw evidence: 合计 ${report.rawEvidence.totalRecords} 行（raw ${report.rawEvidence.roleTotals.rawEvidence} + 订正记录 ${report.rawEvidence.roleTotals.correctionRecord}），issues=${report.rawEvidence.issues.length}`
  )
  for (const entry of report.rawEvidence.entries) {
    lines.push(
      `  ${entry.source} [${entry.role}] ${entry.records} 行 / ${entry.bytes} B / verified=${entry.verified}`
    )
  }
  if (report.registry.issueDetails.length > 0) {
    lines.push('语料校验 issue:')
    for (const issue of report.registry.issueDetails.slice(0, 10)) {
      lines.push(`  ${issue.code} ${issue.caseId} ${issue.field}: ${issue.message}`)
    }
  }
  lines.push(
    `evidence: verified=${report.evidence.verifiedRecords} unresolved=${report.evidence.unresolvedRecords} distinctPn=${report.evidence.distinctPns} verifiedPn=${report.evidence.verifiedPns}`
  )
  lines.push(
    `registry: providers=${report.registry.providerIds.length} issues=${report.registry.issues} 代表 PN=${report.registry.representativePnCount}`
  )
  lines.push(
    `case: canonical=${report.caseKinds.canonicalTotal}（evidence=${report.caseKinds.evidenceBacked} confirmedExpectation=${report.caseKinds.confirmedExpectation} regression=${report.caseKinds.manualRegression}）generated=${report.caseKinds.generated}`
  )
  lines.push(`caseId 前缀分布: ${JSON.stringify(report.caseKinds.byIdPrefix)}`)
  lines.push(`inputContext 分布: ${JSON.stringify(report.caseKinds.byInputContext)}`)
  lines.push(`canonical 依据分布: ${JSON.stringify(report.caseKinds.byBasisCanonical)}`)
  lines.push(`generated 依据分布: ${JSON.stringify(report.caseKinds.byBasisGenerated)}`)
  lines.push(`provenance 分布: ${JSON.stringify(report.caseKinds.byProvenanceKind)}`)
  lines.push(`introducedBy 分布: ${JSON.stringify(report.caseKinds.byIntroducedBy)}`)
  lines.push(`tag 分布: ${JSON.stringify(report.caseKinds.byTag)}`)
  lines.push(
    `execution: total=${report.execution.total} pass=${report.execution.pass} fail=${report.execution.fail}`
  )
  for (const [path, bucket] of Object.entries(report.execution.byPath)) {
    lines.push(`  ${path}: total=${bucket.total} pass=${bucket.pass} fail=${bucket.fail}`)
  }
  lines.push(
    `generated 完整性: total=${report.generatedIntegrity.total} withParent=${report.generatedIntegrity.withParent} withTemplate=${report.generatedIntegrity.withTemplate} templates=${report.generatedIntegrity.distinctTemplates} parents=${report.generatedIntegrity.distinctParents}`
  )
  lines.push('跨 inputContext 一致性（证明本阶段不实施 inputContext runtime）:')
  for (const item of report.crossContextDeterminism) {
    lines.push(`  ${item.caseId} contexts=${item.contexts.join(',')} identical=${item.identical}`)
    lines.push(`    ${item.detail}`)
  }
  if (report.execution.failures.length > 0) {
    lines.push('执行失败:')
    for (const item of report.execution.failures) {
      lines.push(`  ${item.executionId} expected=${item.expected} actual=${item.actual} ${item.message}`)
    }
  }
  return lines.join('\n')
}
