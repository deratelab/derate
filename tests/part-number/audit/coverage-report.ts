/**
 * 覆盖报告：把源数据、模板、代表组、生成案例与执行结果汇总为可复核产物。
 *
 * 与其它产物分离：
 * - 源数据：`tests/fixtures/part-number/**`（只读，不改写）；
 * - 模板库：`desc-templates.ts`；
 * - 代表组与生成案例：`representative-pns.ts` / `pn-groups.ts`（运行时确定性重建）；
 * - 覆盖报告：本模块输出 JSON 到操作系统临时目录（与既有料号回归产物同目录约定）。
 */
import type {
  AuditRecord,
  AuditResult,
  AuditSourceId,
  CoverageReport,
  DescTemplate,
  PnGroup,
  RepresentativeSelection
} from './types'
import { AUDIT_SOURCES } from './data-audit'
import { countCases } from './pn-groups'
import { stableHash } from './representative-pns'

/** `pn-cases.private.spec.ts` 的非数据驱动测试组成；修改测试结构时必须同步此报告口径。 */
export const PN_TEST_STRUCTURE = {
  auditEvidenceTests: 15,
  structuralReportMetaTests: 8,
  existingContractTests: 3
} as const

/** 覆盖报告的确定性指纹：组、用例与期望值排序后拼接 */
export function caseSetFingerprint(groups: PnGroup[]): string {
  const parts: string[] = []
  for (const group of [...groups].sort((a, b) => a.groupId.localeCompare(b.groupId))) {
    for (const item of [...group.cases].sort((a, b) => a.caseId.localeCompare(b.caseId))) {
      parts.push(
        [
          group.groupId,
          item.caseId,
          item.kind,
          item.templateIds.join('+'),
          item.input,
          item.expectation,
          item.expectedPn ?? '',
          item.expectedParsedPackage,
          String(item.genConfig.series),
          item.genConfig.package_
        ].join('\u0001')
      )
    }
  }
  return stableHash(parts.join('\u0002'))
}

/** 报告构建输入 */
export interface CoverageReportInput {
  audit: AuditResult
  templates: DescTemplate[]
  selection: RepresentativeSelection
  groups: PnGroup[]
  generatedAt?: string
}

/** 构建覆盖报告 */
export function buildCoverageReport(input: CoverageReportInput): CoverageReport {
  const { audit, templates, selection, groups } = input

  const renderedByTemplate = new Map<string, number>()
  const skippedByTemplate = new Map<string, number>()
  for (const group of groups) {
    for (const templateId of group.provenance.templates) {
      renderedByTemplate.set(templateId, (renderedByTemplate.get(templateId) ?? 0) + 1)
    }
    for (const templateId of group.notApplicableTemplateIds) {
      skippedByTemplate.set(templateId, (skippedByTemplate.get(templateId) ?? 0) + 1)
    }
  }

  const sourceRows = AUDIT_SOURCES.map((source: AuditSourceId) => ({
    source,
    rows: audit.summary.rowsBySource[source] ?? 0
  }))

  const dimensionMap = new Map<string, Set<string>>()
  for (const target of selection.dimensionTargets) {
    if (!dimensionMap.has(target.dimension)) dimensionMap.set(target.dimension, new Set())
    dimensionMap.get(target.dimension)!.add(target.value)
  }

  const perGroup = groups.map((group) => ({
    groupId: group.groupId,
    expectedPn: group.expectedPn,
    originalCases: group.cases.filter((item) => item.kind === 'original').length,
    generatedCases: group.cases.filter((item) => item.kind === 'template').length,
    specialCases: group.cases.filter((item) => item.kind === 'boundary').length,
    templates: group.provenance.templates,
    notApplicableTemplateIds: group.notApplicableTemplateIds
  }))

  const totals = countCases(groups)
  const allCases = groups.flatMap((group) => group.cases)
  const slashPnCells = audit.records.filter((record) => record.pn.includes('/'))
  const distinctMultiPnRows = slashPnCells.filter((record) => record.mergedPns.length > 1)
  const duplicateSamePnCells = slashPnCells.filter((record) => record.mergedPns.length === 1)

  const unresolvedSamples = audit.records
    .filter((record) => record.expectedPn === null)
    .slice(0, 20)
    .map((record: AuditRecord) => ({
      caseId: record.caseId,
      pn: record.pn,
      classification: record.classification,
      reason: record.reason
    }))

  const templateNotApplicable = groups.flatMap((group) =>
    group.notApplicableTemplateIds.map((templateId) => {
      const template = templates.find((item) => item.templateId === templateId)
      return {
        groupId: group.groupId,
        templateId,
        applicabilityText: template?.applicabilityText ?? ''
      }
    })
  )

  return {
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    deterministicKey: caseSetFingerprint(groups),
    sourceRows,
    audit: {
      totalRows: audit.summary.totalRows,
      byClassification: audit.summary.byClassification,
      byBasis: audit.summary.byBasis,
      verified: audit.summary.verified,
      unresolved: audit.summary.unresolved,
      distinctPns: audit.summary.distinctPns,
      verifiedDistinctPns: audit.summary.verifiedDistinctPns,
      productDecisions: audit.summary.productDecisions
    },
    templates: templates.map((template) => ({
      templateId: template.templateId,
      sourceCaseIds: template.sourceCaseIds,
      sourceShapes: template.sourceShapes,
      requiredFields: [...template.requiredFields],
      optionalFields: [...template.optionalFields],
      applicabilityText: template.applicabilityText,
      applicablePnPairCount: renderedByTemplate.get(template.templateId) ?? 0,
      notApplicableCount: skippedByTemplate.get(template.templateId) ?? 0
    })),
    representative: {
      count: selection.selected.length,
      dimensionTargets: selection.dimensionTargets.length,
      deterministicKey: selection.deterministicKey,
      entries: selection.selected.map((entry) => ({
        pn: entry.pn,
        reason: entry.reason,
        coverageWeight: entry.coverageWeight,
        newTargetKeys: entry.newTargetKeys,
        evidenceCaseIds: entry.evidenceCaseIds,
        templates: entry.applicableTemplateIds
      })),
      notSelectedCount: selection.notSelected.length
    },
    productCoverage: [...dimensionMap.entries()]
      .map(([dimension, values]) => ({ dimension, values: [...values].sort() }))
      .sort((a, b) => a.dimension.localeCompare(b.dimension)),
    perGroup,
    caseTotals: {
      original: totals.original,
      generated: totals.generated,
      special: totals.special,
      total: totals.original + totals.generated + totals.special
    },
    coverageTotals: {
      rawRecords: audit.summary.totalRows,
      verifiedRecords: audit.summary.verified,
      unresolvedRecords: audit.summary.unresolved,
      cataloguedTemplates: templates.length,
      applicablePnTemplatePairs: [...renderedByTemplate.values()].reduce((sum, count) => sum + count, 0),
      executedGeneratedCases: totals.generated,
      representativePns: selection.selected.length,
      originalPnCases: totals.original,
      generatedPnCases: totals.generated,
      specialPnCases: totals.special,
      abnormalPnCases: allCases.filter((item) => item.expectation !== 'EXACT_PN').length,
      slashPnCells: {
        total: slashPnCells.length,
        distinctMultiPnRows: distinctMultiPnRows.length,
        duplicateSamePnCells: duplicateSamePnCells.length
      },
      ...PN_TEST_STRUCTURE
    },
    execution: {
      normal: allCases.filter((item) => item.expectation === 'EXACT_PN').length,
      abnormal: allCases.filter((item) => item.expectation !== 'EXACT_PN').length
    },
    abnormalCases: groups.flatMap((group) =>
      group.cases
        .filter((item) => item.expectation !== 'EXACT_PN')
        .map((item) => ({
          groupId: group.groupId,
          caseId: item.caseId,
          input: item.input,
          expectation: item.expectation,
          note: item.note
        }))
    ),
    confirmedExpectationCases: groups.flatMap((group) =>
      group.cases
        .filter((item) => item.source.includes('confirmed-expectation:'))
        .map((item) => ({
          groupId: group.groupId,
          caseId: item.caseId,
          source: item.source,
          pn: group.expectedPn
        }))
    ),
    unresolved: {
      count: unresolvedSamples.length + Math.max(0, audit.summary.unresolved - unresolvedSamples.length),
      byClassification: audit.summary.byClassification,
      samples: unresolvedSamples
    },
    templateNotApplicable,
    missingExpectedBasis: audit.records.filter((record) => record.expectedPn === null).length,
    executionFailures: [],
    noCandidate: []
  }
}

/** 报告文本化（供测试输出复核） */
export function formatCoverageReport(report: CoverageReport): string {
  const lines: string[] = []
  lines.push('========== 料号测试体系覆盖报告 ==========')
  lines.push(`确定性指纹: ${report.deterministicKey}`)
  lines.push(
    `源数据行数: ${report.sourceRows.map((item) => `${item.source}=${item.rows}`).join(' ')}（合计 ${report.audit.totalRows}）`
  )
  lines.push(
    `审计: verified=${report.audit.verified} unresolved=${report.audit.unresolved} ` +
      `distinctPn=${report.audit.distinctPns} verifiedPn=${report.audit.verifiedDistinctPns}`
  )
  lines.push('--- 审计分类 ---')
  for (const [key, value] of Object.entries(report.audit.byClassification)) {
    lines.push(`  ${key}: ${value}`)
  }
  lines.push('--- expectedPn 依据 ---')
  for (const [key, value] of Object.entries(report.audit.byBasis)) {
    lines.push(`  ${key}: ${value}`)
  }
  lines.push('--- 模板 ---')
  for (const template of report.templates) {
    lines.push(
      `  ${template.templateId}: 来源 ${template.sourceCaseIds.length} 条 | applicable PN-pairs ${template.applicablePnPairCount} | 不适用 ${template.notApplicableCount}`
    )
  }
  lines.push(`--- 代表 PN（${report.representative.count} 个，目标 ${report.representative.dimensionTargets} 项）---`)
  for (const entry of report.representative.entries) {
    lines.push(`  ${entry.pn}: 权重 ${entry.coverageWeight} | 新增 ${entry.newTargetKeys.join(',')}`)
  }
  lines.push('--- 产品维度覆盖 ---')
  for (const item of report.productCoverage) {
    lines.push(`  ${item.dimension}: ${item.values.join(',')}`)
  }
  lines.push('--- 用例统计 ---')
  lines.push(
    `  original=${report.caseTotals.original} generated=${report.caseTotals.generated} special=${report.caseTotals.special} total=${report.caseTotals.total}`
  )
  lines.push(`  normal=${report.execution.normal} abnormal=${report.execution.abnormal}`)
  lines.push('--- 固定统计口径 ---')
  const totals = report.coverageTotals
  lines.push(`  raw=${totals.rawRecords} verified=${totals.verifiedRecords} unresolved=${totals.unresolvedRecords}`)
  lines.push(
    `  cataloguedTemplates=${totals.cataloguedTemplates} applicablePnTemplatePairs=${totals.applicablePnTemplatePairs} executedGeneratedCases=${totals.executedGeneratedCases}`
  )
  lines.push(
    `  representativePn=${totals.representativePns} original=${totals.originalPnCases} generated=${totals.generatedPnCases} special=${totals.specialPnCases} abnormal=${totals.abnormalPnCases}`
  )
  lines.push(
    `  auditEvidenceTests=${totals.auditEvidenceTests} structuralReportMetaTests=${totals.structuralReportMetaTests} existingContractTests=${totals.existingContractTests}`
  )
  lines.push(
    `  slashPnCells=${totals.slashPnCells.total} distinctMultiPnRawRows=${totals.slashPnCells.distinctMultiPnRows} duplicateSamePnCells=${totals.slashPnCells.duplicateSamePnCells}`
  )
  lines.push(`--- 未解决项（${report.unresolved.count}）---`)
  for (const sample of report.unresolved.samples) {
    lines.push(`  ${sample.caseId} [${sample.classification}] ${sample.pn} :: ${sample.reason}`)
  }
  lines.push('--- 模板不适用 ---')
  for (const item of report.templateNotApplicable.slice(0, 20)) {
    lines.push(`  ${item.groupId} / ${item.templateId} :: ${item.applicabilityText}`)
  }
  lines.push(`缺少 expectedPn 依据: ${report.missingExpectedBasis}`)
  lines.push(`执行失败: ${report.executionFailures.length} | 无候选: ${report.noCandidate.length}`)
  return lines.join('\n')
}
