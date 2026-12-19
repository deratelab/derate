/**
 * Expectation Basis Validator（G01）。
 *
 * 冻结口径：
 * - 只有 `FROZEN_RULE` / `CORRECTION_RECORD` / `CONFIRMED_EXPECTATION` / `DATA_AUTHORITY`
 *   可以产生 verified expectation；
 * - `RAW_PN` 被 schema/validator **拒绝**作为 oracle（只能作为 provenance evidence）；
 * - generated case 必须引用 parent canonical case + templateId。
 */
import type {
  CanonicalCase,
  CorpusIntroducedBy,
  CorpusTag,
  EvidenceKind,
  ExpectationBasis,
  GeneratedCase,
  InputContext
} from './case-schema'
import {
  CORPUS_TAG_VALUES,
  INTRODUCED_BY_VALUES,
  NON_ORACLE_BASES,
  ORACLE_ELIGIBLE_BASES,
  RESERVED_INPUT_CONTEXTS,
  caseKeyOf,
  serializeCase
} from './case-schema'

/** validator issue 码 */
export type CaseIssueCode =
  | 'CASE_ID_EMPTY'
  | 'CASE_ID_UNSTABLE'
  | 'INPUT_EMPTY'
  | 'INPUT_CONTEXT_INVALID'
  | 'BASIS_INVALID'
  | 'RAW_PN_NOT_ORACLE'
  | 'UNRESOLVED_CANNOT_CARRY_EXPECTATION'
  | 'EXPECTATION_INVALID'
  | 'PROVENANCE_INCOMPLETE'
  | 'PROVENANCE_KIND_MISMATCH'
  | 'PROVENANCE_PARENT_NOT_ALLOWED'
  | 'INTRODUCED_BY_MISSING'
  | 'INTRODUCED_BY_UNKNOWN'
  | 'TAG_MISSING'
  | 'TAG_UNKNOWN'
  | 'GENERATION_CONFIG_INVALID'
  | 'GENERATED_PARENT_MISSING'
  | 'GENERATED_PARENT_UNKNOWN'
  | 'GENERATED_TEMPLATE_MISSING'
  | 'GENERATED_TEMPLATE_UNKNOWN'
  | 'DUPLICATE_CASE'

/** 单条 issue */
export interface CaseIssue {
  code: CaseIssueCode
  caseId: string
  field: string
  message: string
}

/** 校验上下文 */
export interface ValidationContext {
  /** 已知模板 id（模板库） */
  knownTemplateIds: ReadonlySet<string>
  /** 已知 parent caseId */
  knownParentCaseIds: ReadonlySet<string>
}

/** 稳定 caseId 形态：`<prefix>:<stable-key>`，不含空白 */
const CASE_ID_PATTERN = /^[a-z][a-z0-9-]*:[^\s]+$/

/** 依据是否可作为 oracle */
export function isOracleEligible(basis: ExpectationBasis): boolean {
  return ORACLE_ELIGIBLE_BASES.includes(basis)
}

/** 依据是否为显式非 oracle */
export function isNonOracleBasis(basis: ExpectationBasis): boolean {
  return NON_ORACLE_BASES.includes(basis)
}

/**
 * 依据 ↔ provenance 证据类型的一致性矩阵（冻结口径的可执行形式）。
 *
 * 说明：`raw_fixture` 表示「证据来自只读 raw 文件」，它可以是**任何**依据的载体
 * （例如同一条 raw 记录既可按冻结规则独立重建，也可与已确认测试期望一致）；
 * 因此 `FROZEN_RULE` / `CONFIRMED_EXPECTATION` 允许 `raw_fixture` —— 关键约束是
 * **依据本身**不得是 `RAW_PN`，而不是证据文件的种类。
 * `template_generated` 是 generated case 的固有证据类型，按继承依据放行（见下方判定）。
 */
const BASIS_EVIDENCE_KINDS: Record<ExpectationBasis, ReadonlyArray<EvidenceKind>> = {
  FROZEN_RULE: ['frozen_rule', 'manual_regression', 'raw_fixture'],
  CORRECTION_RECORD: ['correction_record', 'raw_fixture'],
  CONFIRMED_EXPECTATION: ['confirmed_expectation', 'manual_regression', 'raw_fixture'],
  DATA_AUTHORITY: ['raw_fixture'],
  // 以下两者被拒绝作为 oracle；证据类型仍登记以便报告，不参与期望
  RAW_PN: ['raw_fixture'],
  UNRESOLVED: ['raw_fixture', 'correction_record', 'frozen_rule', 'confirmed_expectation', 'manual_regression']
}

function push(
  issues: CaseIssue[],
  code: CaseIssueCode,
  caseId: string,
  field: string,
  message: string
): void {
  issues.push({ code, caseId, field, message })
}

function validateCommon(
  item: CanonicalCase | GeneratedCase,
  issues: CaseIssue[],
  options: { isGenerated: boolean }
): void {
  const caseId = item.caseId || '(空)'

  if (!item.caseId) push(issues, 'CASE_ID_EMPTY', caseId, 'caseId', 'caseId 不得为空')
  else if (!CASE_ID_PATTERN.test(item.caseId)) {
    push(issues, 'CASE_ID_UNSTABLE', caseId, 'caseId', `caseId 不符合稳定形态 <prefix>:<key>：${item.caseId}`)
  }

  if (!item.input || item.input.trim().length === 0) {
    push(issues, 'INPUT_EMPTY', caseId, 'input', 'input 不得为空')
  }

  if (!RESERVED_INPUT_CONTEXTS.includes(item.inputContext)) {
    push(issues, 'INPUT_CONTEXT_INVALID', caseId, 'inputContext', `未知 inputContext：${String(item.inputContext)}`)
  }

  if (!isOracleEligible(item.expectationBasis)) {
    if (item.expectationBasis === 'RAW_PN') {
      push(
        issues,
        'RAW_PN_NOT_ORACLE',
        caseId,
        'expectationBasis',
        'RAW_PN 仅作 evidence，不得作为 expected 的唯一依据'
      )
    } else {
      push(
        issues,
        'UNRESOLVED_CANNOT_CARRY_EXPECTATION',
        caseId,
        'expectationBasis',
        `依据 ${String(item.expectationBasis)} 不可产生 verified expectation（应登记为 UnresolvedEvidence）`
      )
    }
  }

  // 期望内容本身
  const expectation = item.expectation
  if (expectation.kind === 'EXACT_PN') {
    if (!expectation.pn || expectation.pn.trim().length === 0) {
      push(issues, 'EXPECTATION_INVALID', caseId, 'expectation.pn', 'EXACT_PN 必须给出料号')
    }
    const spec = expectation.spec
    if (!spec.package_ || !Number.isFinite(spec.resistance) || spec.resistance < 0 || !spec.tolerance) {
      push(issues, 'EXPECTATION_INVALID', caseId, 'expectation.spec', 'EXACT_PN 的 spec 字段不完整')
    }
  } else if (expectation.kind === 'PARSED_FIELDS') {
    const keys = Object.keys(expectation.expected)
    if (keys.length === 0) {
      push(issues, 'EXPECTATION_INVALID', caseId, 'expectation.expected', 'PARSED_FIELDS 至少要断言一个字段')
    }
  }

  // provenance
  const provenance = item.provenance
  if (!provenance || !provenance.kind || !provenance.file || !provenance.locator) {
    push(
      issues,
      'PROVENANCE_INCOMPLETE',
      caseId,
      'provenance',
      'provenance 必须包含 kind / file / locator'
    )
  } else {
    // generated case 的证据类型固定为 template_generated（其依据由 parent 继承，单独校验）
    const allowed: ReadonlyArray<EvidenceKind> =
      options.isGenerated && provenance.kind === 'template_generated'
        ? ['template_generated']
        : (BASIS_EVIDENCE_KINDS[item.expectationBasis] ?? [])
    if (!allowed.includes(provenance.kind)) {
      push(
        issues,
        'PROVENANCE_KIND_MISMATCH',
        caseId,
        'provenance.kind',
        `依据 ${item.expectationBasis} 与证据类型 ${provenance.kind} 不匹配（允许：${allowed.join('/')}）`
      )
    }
    if (!options.isGenerated && provenance.kind === 'template_generated') {
      push(
        issues,
        'PROVENANCE_KIND_MISMATCH',
        caseId,
        'provenance.kind',
        'canonical case 的证据类型不得为 template_generated（应登记为 GeneratedCase）'
      )
    }
    if (!options.isGenerated && (provenance.parentCaseId || provenance.templateId)) {
      push(
        issues,
        'PROVENANCE_PARENT_NOT_ALLOWED',
        caseId,
        'provenance',
        'canonical case 不得携带 parentCaseId / templateId（仅 generated case 允许）'
      )
    }
    if (provenance.migration !== 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION') {
      push(
        issues,
        'PROVENANCE_INCOMPLETE',
        caseId,
        'provenance.migration',
        'provenance.migration 必须标记语料治理阶段'
      )
    }
  }

  if (!item.introducedBy) {
    push(issues, 'INTRODUCED_BY_MISSING', caseId, 'introducedBy', 'introducedBy 不得为空')
  } else if (!INTRODUCED_BY_VALUES.includes(item.introducedBy as CorpusIntroducedBy)) {
    push(issues, 'INTRODUCED_BY_UNKNOWN', caseId, 'introducedBy', `未知 introducedBy：${item.introducedBy}`)
  }

  if (!Array.isArray(item.tags) || item.tags.length === 0) {
    push(issues, 'TAG_MISSING', caseId, 'tags', 'tags 不得为空')
  } else {
    for (const tag of item.tags) {
      if (!(CORPUS_TAG_VALUES as ReadonlyArray<string>).includes(tag as CorpusTag)) {
        push(issues, 'TAG_UNKNOWN', caseId, 'tags', `未知 tag：${String(tag)}`)
      }
    }
    if (new Set(item.tags).size !== item.tags.length) {
      push(issues, 'TAG_UNKNOWN', caseId, 'tags', 'tags 存在重复项')
    }
  }

  // 生成配置
  const generationConfig = (item as GeneratedCase).generationConfig
  if (generationConfig) {
    const ok =
      (generationConfig.series === 'GR' || generationConfig.series === 'AG') &&
      generationConfig.package_.length > 0 &&
      generationConfig.power === 0 &&
      generationConfig.unitless === false
    if (!ok) {
      push(
        issues,
        'GENERATION_CONFIG_INVALID',
        caseId,
        'generationConfig',
        'generationConfig 必须显式给出 series/package_，且 power=0、unitless=false（PN 编码不含功率）'
      )
    }
  }
}

/** 校验 canonical case */
export function validateCanonicalCase(item: CanonicalCase, ctx: ValidationContext): CaseIssue[] {
  // canonical case 不引用 parent/template，故 ctx 仅用于保持与 generated case 一致的调用签名
  void ctx
  const issues: CaseIssue[] = []
  validateCommon(item, issues, { isGenerated: false })
  if (item.expectationBasis === 'CORRECTION_RECORD' && item.provenance.kind !== 'correction_record') {
    push(
      issues,
      'PROVENANCE_KIND_MISMATCH',
      item.caseId,
      'provenance.kind',
      'CORRECTION_RECORD 依据必须来自订正记录'
    )
  }
  return issues
}

/** 校验 generated case（必须引用 parent + templateId） */
export function validateGeneratedCase(item: GeneratedCase, ctx: ValidationContext): CaseIssue[] {
  const issues: CaseIssue[] = []
  validateCommon(item, issues, { isGenerated: true })

  if (!item.parentCaseId) {
    push(issues, 'GENERATED_PARENT_MISSING', item.caseId, 'parentCaseId', 'generated case 必须引用 parent canonical case')
  } else if (!ctx.knownParentCaseIds.has(item.parentCaseId)) {
    push(
      issues,
      'GENERATED_PARENT_UNKNOWN',
      item.caseId,
      'parentCaseId',
      `parent canonical case 不存在：${item.parentCaseId}`
    )
  }

  if (!item.templateId) {
    push(issues, 'GENERATED_TEMPLATE_MISSING', item.caseId, 'templateId', 'generated case 必须引用 templateId')
  } else if (!ctx.knownTemplateIds.has(item.templateId)) {
    push(issues, 'GENERATED_TEMPLATE_UNKNOWN', item.caseId, 'templateId', `未知 templateId：${item.templateId}`)
  }

  if (item.provenance.kind !== 'template_generated') {
    push(
      issues,
      'PROVENANCE_KIND_MISMATCH',
      item.caseId,
      'provenance.kind',
      'generated case 的 provenance.kind 必须为 template_generated'
    )
  }
  if (item.provenance.parentCaseId !== item.parentCaseId) {
    push(
      issues,
      'PROVENANCE_INCOMPLETE',
      item.caseId,
      'provenance.parentCaseId',
      'provenance.parentCaseId 必须与 parentCaseId 一致'
    )
  }
  if (item.provenance.templateId !== item.templateId) {
    push(
      issues,
      'PROVENANCE_INCOMPLETE',
      item.caseId,
      'provenance.templateId',
      'provenance.templateId 必须与 templateId 一致'
    )
  }
  if (item.expectationBasis === 'UNRESOLVED' || item.expectationBasis === 'RAW_PN') {
    push(
      issues,
      'RAW_PN_NOT_ORACLE',
      item.caseId,
      'expectationBasis',
      'generated case 必须继承可用作 oracle 的预期依据'
    )
  }
  return issues
}

/** 全量校验：case 级 + 身份键唯一性（同 (caseId,inputContext) 不得出现不同内容） */
export function validateCorpusItems(
  cases: CanonicalCase[],
  generated: GeneratedCase[],
  ctx: ValidationContext
): CaseIssue[] {
  const issues: CaseIssue[] = []
  for (const item of cases) issues.push(...validateCanonicalCase(item, ctx))
  for (const item of generated) issues.push(...validateGeneratedCase(item, ctx))

  const seen = new Map<string, string>()
  for (const item of [...cases, ...generated]) {
    const key = caseKeyOf(item.caseId, item.inputContext as InputContext)
    const serialized = serializeCase(item)
    const existing = seen.get(key)
    if (existing !== undefined && existing !== serialized) {
      push(
        issues,
        'DUPLICATE_CASE',
        item.caseId,
        'caseId',
        `同一 (caseId, inputContext) 出现不同内容：${key}`
      )
      continue
    }
    if (existing === undefined) seen.set(key, serialized)
  }
  return issues
}
