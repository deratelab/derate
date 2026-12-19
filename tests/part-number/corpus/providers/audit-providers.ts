/**
 * G02 迁移：audit / raw evidence → canonical case。
 *
 * 三个 provider：
 * - `audit-representative-cases`：代表 PN 的 original case（由代表 PN 选取驱动）；
 * - `audit-focused-evidence-cases`：聚焦证据集（`ag_codes.json` 的 AG 编码集、
 *   `bclass_regen.json` 的正式订正记录）逐行迁移——这两个文件本身即专项测试证据；
 * - `unresolved-evidence`：全部 unresolved 记录登记为 `UnresolvedEvidence`（与 verified 分离）。
 *
 * 依据映射（audit → corpus 冻结枚举）：`FROZEN_ENCODING_RULES` → `FROZEN_RULE`、
 * `FORMAL_CORRECTION_RECORD` → `CORRECTION_RECORD`、`CONFIRMED_TEST_EXPECTATION` → `CONFIRMED_EXPECTATION`。
 * raw PN 仅作为一致性证据：期望值来自独立 oracle 对**描述显式字段**的重建结果。
 */
import type { AuditRecord, ExpectedSpec } from '../../audit/types'
import type {
  CanonicalCase,
  CorpusTag,
  ExpectationBasis,
  ProvenanceModel,
  UnresolvedEvidence
} from '../case-schema'
import type { CorpusContext } from '../context'
import type { CorpusProvider, CorpusProviderOutput } from '../registry'

/** 聚焦证据集（逐行迁移的 raw 文件） */
const FOCUSED_EVIDENCE_SOURCES: ReadonlyArray<string> = ['ag_codes.json', 'bclass_regen.json']

/** audit 依据 → corpus 冻结依据 */
const AUDIT_BASIS_TO_CORPUS: Readonly<Record<string, ExpectationBasis>> = {
  FROZEN_ENCODING_RULES: 'FROZEN_RULE',
  FORMAL_CORRECTION_RECORD: 'CORRECTION_RECORD',
  CONFIRMED_TEST_EXPECTATION: 'CONFIRMED_EXPECTATION'
}

/** 语料治理阶段标识 */
const GOVERNANCE = 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION' as const

/** audit caseId → canonical caseId（供 parent 引用复用，保证同一来源只产生一个 id） */
export function canonicalCaseIdOfAuditRecord(auditCaseId: string): string {
  return `raw:${auditCaseId}`
}

/** audit 依据 → corpus 冻结依据（供 provider 共享，避免两处映射漂移） */
export function corpusBasisForAuditRecord(record: AuditRecord): ExpectationBasis {
  const basis = AUDIT_BASIS_TO_CORPUS[record.basis]
  if (!basis) throw new Error(`${record.caseId} 的 audit basis ${record.basis} 无对应 corpus 依据`)
  return basis
}

function provenanceOf(record: AuditRecord): ProvenanceModel {
  return {
    kind: record.isCorrection ? 'correction_record' : 'raw_fixture',
    file: `tests/fixtures/part-number/${record.source}`,
    locator: `#${record.locator}`,
    evidenceCaseIds: [record.caseId],
    migration: GOVERNANCE,
    note: record.isCorrection ? `订正字段：${record.correctionField ?? '未知'}` : undefined
  }
}

function specOf(record: AuditRecord): ExpectedSpec {
  const breakdown = record.breakdown
  if (!breakdown) throw new Error(`${record.caseId} 缺少 breakdown（不应出现在 verified 集）`)
  return {
    package_: breakdown.size,
    resistance: breakdown.resistance,
    tolerance: breakdown.tolText
  }
}

/**
 * tag 必须是被审计记录的**纯函数**：同一 raw 记录无论由哪个 provider 声明，
 * canonical case 内容都必须完全一致，否则 registry 会判定 DUPLICATE_CASE。
 * 「是否代表 PN」属于报告维度（由代表集导出），不进入 case tags。
 */
function tagsOf(record: AuditRecord): CorpusTag[] {
  const tags: CorpusTag[] = ['resistor', 'original']
  if (record.isCorrection) tags.push('correction-record')
  const resistance = record.breakdown?.resistance ?? -1
  if (resistance === 0) tags.push('zero-ohm')
  else if (resistance > 0 && resistance < 1) tags.push('low-ohm')
  return tags
}

/** canonical case：raw 证据 → 冻结期望 */
function canonicalFromRecord(record: AuditRecord): CanonicalCase | null {
  if (record.expectedPn === null) return null
  const basis = corpusBasisForAuditRecord(record)
  return {
    caseId: canonicalCaseIdOfAuditRecord(record.caseId),
    inputContext: 'FREE_TEXT_SEARCH',
    category: 'resistor',
    input: record.desc,
    expectation: { kind: 'EXACT_PN', pn: record.expectedPn, spec: specOf(record) },
    expectationBasis: basis,
    provenance: provenanceOf(record),
    introducedBy: 'PART_NUMBER_PARSER_CORRECTNESS',
    tags: tagsOf(record)
  }
}

/**
 * 展开 pn-groups 的合并来源（形如 `original:A + template:T + pn-boundary:X`）。
 *
 * 合并只发生在「同一输入 + 同一上下文」上；本函数让每个 provider 只取自己关心的来源标记，
 * 因此**合并不会丢弃任何 provenance**：同一输入由不同来源声明时，各自成为独立 case
 * （canonical / generated / regression），验证不被合并。
 */
export function sourceTokens(source: string, prefix: string): string[] {
  const marker = `${prefix}:`
  return source
    .split(' + ')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(marker))
    .map((part) => part.slice(marker.length))
    .filter((part) => part.length > 0)
}

/** 代表 PN 的 original case（每条 raw 证据记录一个 case） */
export const auditRepresentativeProvider: CorpusProvider = {
  providerId: 'audit-representative-cases',
  load(context: CorpusContext): CorpusProviderOutput {
    const cases: CanonicalCase[] = []
    for (const group of context.groups) {
      for (const item of group.cases) {
        // 不依赖 item.kind：合并后的 kind 会被最小等级覆盖，来源标记才是权威
        for (const evidenceCaseId of sourceTokens(item.source, 'original')) {
          const record = context.audit.byCaseId.get(evidenceCaseId)
          if (!record) throw new Error(`original 来源 ${item.caseId} 找不到证据 ${evidenceCaseId}`)
          const canonical = canonicalFromRecord(record)
          if (canonical) cases.push(canonical)
        }
      }
    }
    return { providerId: this.providerId, cases, generated: [], unresolved: [] }
  }
}

/** 聚焦证据集逐行迁移 */
export const auditFocusedEvidenceProvider: CorpusProvider = {
  providerId: 'audit-focused-evidence-cases',
  load(context: CorpusContext): CorpusProviderOutput {
    const cases: CanonicalCase[] = []
    for (const record of context.audit.records) {
      if (!FOCUSED_EVIDENCE_SOURCES.includes(record.source)) continue
      const canonical = canonicalFromRecord(record)
      if (canonical) cases.push(canonical)
    }
    return { providerId: this.providerId, cases, generated: [], unresolved: [] }
  }
}

/** 全部 unresolved 记录登记为证据（不进入可执行用例） */
export const unresolvedEvidenceProvider: CorpusProvider = {
  providerId: 'unresolved-evidence',
  load(context: CorpusContext): CorpusProviderOutput {
    const unresolved: UnresolvedEvidence[] = []
    for (const record of context.audit.records) {
      if (record.expectedPn !== null) continue
      unresolved.push({
        evidenceId: record.caseId,
        inputContext: 'FREE_TEXT_SEARCH',
        input: record.desc,
        classification: record.classification,
        reason: record.reason,
        basis: 'UNRESOLVED',
        provenance: provenanceOf(record),
        introducedBy: 'PART_NUMBER_PARSER_CORRECTNESS',
        tags: ['resistor', 'abnormal']
      })
    }
    return { providerId: this.providerId, cases: [], generated: [], unresolved }
  }
}
