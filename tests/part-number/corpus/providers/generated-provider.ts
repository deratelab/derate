/**
 * G02 迁移：template-generated case（冻结口径：必须引用 parent canonical case + templateId）。
 *
 * - 输入由模板**重新渲染**得到（确定性纯函数），因此合并不会导致描述失真；
 * - parent 选取为确定性规则：该代表 PN 的全部证据中 canonical caseId 最小者；
 * - 期望与依据从 parent 继承；template 变化只影响本类用例，不改写 parent，也不写回 raw fixture。
 */
import { decodePn } from '../../audit/pn-oracle'
import { templateRenderContext } from '../../audit/desc-templates'
import type { CorpusTag, GeneratedCase } from '../case-schema'
import type { CorpusContext } from '../context'
import type { CorpusProvider, CorpusProviderOutput } from '../registry'
import { canonicalCaseIdOfAuditRecord, corpusBasisForAuditRecord } from './audit-providers'

const GOVERNANCE = 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION' as const

export const templateGeneratedProvider: CorpusProvider = {
  providerId: 'template-generated-cases',
  load(context: CorpusContext): CorpusProviderOutput {
    const generated: GeneratedCase[] = []

    for (const group of context.groups) {
      const breakdown = decodePn(group.expectedPn)
      if (!breakdown) throw new Error(`${group.groupId} 的期望料号无法由 oracle 解码`)

      // parent：该期望料号的全部证据中 canonical caseId 最小者（确定性）
      const evidence = context.audit.records
        .filter((record) => record.expectedPn === group.expectedPn)
        .sort((a, b) =>
          canonicalCaseIdOfAuditRecord(a.caseId).localeCompare(canonicalCaseIdOfAuditRecord(b.caseId))
        )
      const parent = evidence[0]
      if (!parent) continue

      const parentCaseId = canonicalCaseIdOfAuditRecord(parent.caseId)
      const basis = corpusBasisForAuditRecord(parent)
      const inheritedTags: CorpusTag[] = ['resistor', 'template-generated', 'pn-specific']
      if (parent.isCorrection) inheritedTags.push('correction-record')
      const renderContext = templateRenderContext(breakdown)

      // 遍历 merged 的 templateId 集合（不依赖 item.kind：合并后 kind 可能被最小等级覆盖）
      const templateIds = [...new Set(group.cases.flatMap((item) => item.templateIds))].sort()
      for (const templateId of templateIds) {
        const template = context.templates.find((entry) => entry.templateId === templateId)
        if (!template) throw new Error(`${group.groupId} 引用了未登记模板 ${templateId}`)
        generated.push({
          caseId: `gen:${parentCaseId}:${templateId}`,
          parentCaseId,
          templateId,
          inputContext: 'FREE_TEXT_SEARCH',
          input: template.formatter(breakdown, renderContext),
          expectation: {
            kind: 'EXACT_PN',
            pn: group.expectedPn,
            spec: group.expectedSpec
          },
          expectationBasis: basis,
          provenance: {
            kind: 'template_generated',
            file: 'tests/part-number/audit/desc-templates.ts',
            locator: templateId,
            evidenceCaseIds: [...template.sourceCaseIds],
            parentCaseId,
            templateId,
            migration: GOVERNANCE,
            note: `来源形态：${template.sourceShapes.join(' | ')}`
          },
          introducedBy: GOVERNANCE,
          tags: inheritedTags,
          generationConfig: group.genConfig
        })
      }
    }

    return { providerId: this.providerId, cases: [], generated, unresolved: [] }
  }
}
