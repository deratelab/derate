/**
 * Canonical Case Schema —— 料号测试语料治理（G01）。
 *
 * 现行测试规范：`docs/architecture.md#testing-contract`
 * 本文件保留既有 corpus 契约；G03 仅检查有限历史映射，不作为新增测试的目录登记规则。
 *
 * 冻结口径：
 * - 只读 raw evidence manifest + 统一 case registry；
 * - verified / unresolved 明确分离；`RAW_PN` 仅作 evidence，不得作为 oracle；
 * - generated case 必须引用 parent canonical case + templateId，且不得写回 raw fixture；
 * - 预留 `FREE_TEXT_SEARCH` / `FULL_BOM_ROW` / `STRUCTURED_BOM_FIELDS`，**本阶段不实施其 runtime**
 *   （运行时不读取 `inputContext`，该字段仅作为 schema 字段与报告维度）。
 */
import type { ExpectedSpec } from '../audit/types'

/**
 * 输入上下文字段（**预留**）。
 *
 * 本阶段仅作为 schema 枚举存在：没有任何执行路径读取该字段来改变行为；
 * 具体归类与语义由 `PART_NUMBER_INPUT_CONTEXT_IMPLEMENTATION` 按其 acceptance matrix 实施。
 */
export type InputContext = 'FREE_TEXT_SEARCH' | 'FULL_BOM_ROW' | 'STRUCTURED_BOM_FIELDS'

/** 预留上下文的完整枚举（用于 schema 校验与报告） */
export const RESERVED_INPUT_CONTEXTS: ReadonlyArray<InputContext> = [
  'FREE_TEXT_SEARCH',
  'FULL_BOM_ROW',
  'STRUCTURED_BOM_FIELDS'
]

/**
 * 期望来源（expectation basis）。
 *
 * 只有 `FROZEN_RULE` / `CORRECTION_RECORD` / `CONFIRMED_EXPECTATION` / `DATA_AUTHORITY`
 * 可以产生 verified expectation；`RAW_PN` 与 `UNRESOLVED` 被 validator 拒绝作为 oracle
 * （`RAW_PN` 只能作为 provenance evidence 出现）。
 */
export type ExpectationBasis =
  | 'FROZEN_RULE'
  | 'CORRECTION_RECORD'
  | 'CONFIRMED_EXPECTATION'
  | 'DATA_AUTHORITY'
  | 'RAW_PN'
  | 'UNRESOLVED'

/** 可作为 oracle 的依据（冻结集合） */
export const ORACLE_ELIGIBLE_BASES: ReadonlyArray<ExpectationBasis> = [
  'FROZEN_RULE',
  'CORRECTION_RECORD',
  'CONFIRMED_EXPECTATION',
  'DATA_AUTHORITY'
]

/** 不得作为 oracle 的依据 */
export const NON_ORACLE_BASES: ReadonlyArray<ExpectationBasis> = ['RAW_PN', 'UNRESOLVED']

/** provenance 证据类型 */
export type EvidenceKind =
  | 'raw_fixture'
  | 'correction_record'
  | 'confirmed_expectation'
  | 'frozen_rule'
  | 'manual_regression'
  | 'template_generated'

/**
 * 引入该 case 期望的来源阶段（`introducedBy` 口径）。
 *
 * 语义：该 case 的**期望值**由哪个阶段建立（可审计来源），而不是「被搬进 corpus 的动作」。
 * 迁移动作本身记录在 `ProvenanceModel.migration`。
 */
export type CorpusIntroducedBy =
  | 'TAURI_MAINTENANCE'
  | 'S01_PART_NUMBER_SEARCH_SEMANTICS'
  | 'PART_NUMBER_PARSER_CORRECTNESS'
  | 'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION'

export const INTRODUCED_BY_VALUES: ReadonlyArray<CorpusIntroducedBy> = [
  'TAURI_MAINTENANCE',
  'S01_PART_NUMBER_SEARCH_SEMANTICS',
  'PART_NUMBER_PARSER_CORRECTNESS',
  'PART_NUMBER_TEST_CORPUS_GOVERNANCE_IMPLEMENTATION'
]

/** tag 词汇（用于报告分组与 legacy 映射；validator 按该集合校验拼写） */
export const CORPUS_TAG_VALUES = [
  'resistor',
  'original',
  'template-generated',
  'pn-specific',
  'boundary',
  'abnormal',
  'form-equivalence',
  'zero-ohm',
  'low-ohm',
  'correction-record',
  'confirmed-expectation',
  'parser-correctness',
  'representative-pn',
  'governance-schema-probe',
  'input-context-reserved'
] as const

/** tag 词汇（用于报告分组与 legacy 映射） */
export type CorpusTag =
  | 'resistor'
  | 'original'
  | 'template-generated'
  | 'pn-specific'
  | 'boundary'
  | 'abnormal'
  | 'form-equivalence'
  | 'zero-ohm'
  | 'low-ohm'
  | 'correction-record'
  | 'confirmed-expectation'
  | 'parser-correctness'
  | 'representative-pn'
  | 'governance-schema-probe'
  | 'input-context-reserved'

/**
 * provenance 模型：完整来源链，保留 source / file / row / case。
 *
 * - `file`：相对 `frontend-tauri` 的路径（raw fixture 或规则文档）；
 * - `locator`：行号（`#12`）、rownum 或规则条目定位；
 * - `evidenceCaseIds`：反查 raw evidence 的 caseId（`<source>#<locator>`）；
 * - `parentCaseId` / `templateId`：仅 generated case 使用。
 */
export interface ProvenanceModel {
  kind: EvidenceKind
  file: string
  locator: string
  evidenceCaseIds: string[]
  parentCaseId?: string
  templateId?: string
  /** 迁移动作记录（本阶段统一为语料治理阶段） */
  migration: CorpusIntroducedBy
  note?: string
}

/** case 期望形态 */
export type CaseExpectation =
  /**
   * 精确期望料号 + 解析字段。
   * `parsedPackage` 为**解析侧**期望封装（缺省等于 `spec.package_`）：
   * 描述未给出封装时，权威封装由显式生成配置提供，解析侧仍按描述实际内容断言。
   */
  | { kind: 'EXACT_PN'; pn: string; spec: ExpectedSpec; parsedPackage?: string }
  /** 仅断言解析字段（无料号期望） */
  | { kind: 'PARSED_FIELDS'; expected: Partial<ExpectedSpec> }
  /** 既有契约：不构成有效规格（解析返回 null） */
  | { kind: 'PARSE_NULL' }
  /** 既有契约：无冻结精度码时不生成候选（D-TOL-1 fail-fast） */
  | { kind: 'NO_CANDIDATE' }

/** 生成阶段显式配置（描述未提供的字段由测试给出，不让 parser 猜） */
export interface CorpusGenerationConfig {
  series: 'GR' | 'AG'
  package_: string
  power: 0
  unitless: false
}

/** Canonical case（冻结 DoD#1 字段全集） */
export interface CanonicalCase {
  caseId: string
  inputContext: InputContext
  category: 'resistor'
  input: string
  expectation: CaseExpectation
  expectationBasis: ExpectationBasis
  provenance: ProvenanceModel
  introducedBy: CorpusIntroducedBy
  tags: CorpusTag[]
  generationConfig?: CorpusGenerationConfig
}

/** Generated case：必须引用 parent canonical case + templateId（冻结口径） */
export interface GeneratedCase {
  caseId: string
  parentCaseId: string
  templateId: string
  inputContext: InputContext
  input: string
  expectation: CaseExpectation
  expectationBasis: ExpectationBasis
  provenance: ProvenanceModel
  introducedBy: CorpusIntroducedBy
  tags: CorpusTag[]
  generationConfig: CorpusGenerationConfig
}

/**
 * 未解决证据（**不是** case）：`UNRESOLVED` 明确与 verified 分离。
 *
 * 不具备可复核期望，因此既不进入 registry 的可执行用例，也不进入任何 oracle 判定。
 */
export interface UnresolvedEvidence {
  evidenceId: string
  inputContext: InputContext
  input: string
  classification: string
  reason: string
  basis: 'UNRESOLVED'
  provenance: ProvenanceModel
  introducedBy: CorpusIntroducedBy
  tags: CorpusTag[]
}

/** 执行路径（测试侧消费入口；不修改 runtime） */
export type ExecutionPath =
  /** extractResistorSpec → V2 GR/AG RuleCore（规格匹配/生成链路） */
  | 'RESISTOR_SPEC_MATCH'
  /** parsePartNumber + 厂商规则注册表（规则解码链路） */
  | 'PART_NUMBER_RULES'

export const EXECUTION_PATHS: ReadonlyArray<ExecutionPath> = [
  'RESISTOR_SPEC_MATCH',
  'PART_NUMBER_RULES'
]

/** 执行实例：case × inputContext × executionPath 的独立验证单元 */
export interface ExecutionInstance {
  executionId: string
  caseId: string
  inputContext: InputContext
  executionPath: ExecutionPath
  kind: 'canonical' | 'generated'
}

/**
 * 稳定 executionId：`<caseId>::<inputContext>::<executionPath>`。
 * 不同 inputContext 或不同 executionPath 的验证绝不被合并。
 */
export function executionIdOf(
  caseId: string,
  inputContext: InputContext,
  executionPath: ExecutionPath
): string {
  return `${caseId}::${inputContext}::${executionPath}`
}

/** registry 内 case 的身份键：caseId 可跨 inputContext 复用，但不允许同键冲突 */
export function caseKeyOf(caseId: string, inputContext: InputContext): string {
  return `${caseId}::${inputContext}`
}

/** 期望形态的可执行性判定 */
export function expectationIsOracleBearing(expectation: CaseExpectation): boolean {
  return expectation.kind !== 'PARSE_NULL'
}

/** 序列化 case（用于确定性指纹；字段顺序固定） */
export function serializeCase(item: CanonicalCase | GeneratedCase): string {
  return [
    item.caseId,
    item.inputContext,
    item.input,
    item.expectation.kind,
    serializeExpectation(item.expectation),
    item.expectationBasis,
    item.provenance.kind,
    item.provenance.file,
    item.provenance.locator,
    item.provenance.parentCaseId ?? '',
    item.provenance.templateId ?? '',
    item.introducedBy,
    [...item.tags].sort().join(','),
    item.generationConfig
      ? `${item.generationConfig.series}/${item.generationConfig.package_}/${item.generationConfig.power}/${item.generationConfig.unitless}`
      : ''
  ].join('\u0001')
}

/** 序列化期望 */
export function serializeExpectation(expectation: CaseExpectation): string {
  if (expectation.kind === 'EXACT_PN') {
    return [
      expectation.pn,
      expectation.spec.package_,
      expectation.spec.resistance,
      expectation.spec.tolerance,
      expectation.parsedPackage ?? expectation.spec.package_
    ].join('|')
  }
  if (expectation.kind === 'PARSED_FIELDS') {
    const e = expectation.expected
    return `pkg=${e.package_ ?? ''}|r=${e.resistance ?? ''}|tol=${e.tolerance ?? ''}`
  }
  return expectation.kind
}
