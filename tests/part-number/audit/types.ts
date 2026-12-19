/**
 * 料号测试体系：类型定义。
 *
 * 本目录实现「代表 PN 集 + 共享描述模板库 + PN 专属案例」三层结构，并把源数据审计、
 * 模板库、代表组、生成案例与覆盖报告分别落在独立模块中：
 *
 * - `types.ts`              本文件：全部公共类型；
 * - `pn-oracle.ts`          独立于被测 parser / generator 的冻结算码 oracle；
 * - `data-audit.ts`         源数据加载、分类裁决与 provenance 保留；
 * - `desc-templates.ts`     共享描述模板库；
 * - `representative-pns.ts` 确定性代表 PN 选取；
 * - `pn-groups.ts`          PN 测试组与用例集；
 * - `coverage-report.ts`    覆盖报告构建与文本化。
 */

/** 审计源角色标识（归档私有正本，公开合成测试仅复用逻辑角色） */
export type AuditSourceId =
  | 'gaintOhm.json'
  | 'other.json'
  | 'gaintOhm.csv'
  | 'ag_codes.json'
  | 'bclass_regen.json'

/** 审计分类（用户约定的五类，另拆出「合并单元格」与「订正记录不可自洽」两种子情形） */
export type AuditClass =
  /** 可确认正常数据：描述显式字段与冻结算码规则重建出的料号一致 */
  | 'CONFIRMED_NORMAL'
  /** 订正记录已确认：正式订正记录的料号与描述经冻结算码规则复核一致 */
  | 'CONFIRMED_CORRECTION'
  /** 同一描述对应不同料号（含同一单元格合并多个料号） */
  | 'DESC_MULTI_PN'
  /** 料号与描述冲突 */
  | 'PN_DESC_CONFLICT'
  /** 订正未同步：订正记录的料号与描述仍不一致，描述侧尚未同步 */
  | 'CORRECTION_UNSYNCED'
  /** 描述、正式订正或既有确认期望均不能独立确定料号所需的系列 */
  | 'UNRESOLVED_EXPECTATION'
  /** 缺少可靠 expectedPn：非 GR/AG 编码、描述字段不可读或精度无冻结码 */
  | 'NO_RELIABLE_EXPECTED_PN'

/**
 * expectedPn 权威来源（按优先级由高到低）。
 * 记录级审计只允许前三种来源产生非空 `expectedPn`；其余一律 `UNRESOLVED`。
 */
export type ExpectedPnBasis =
  /** 已冻结编码规则（GR/AG 命名规则 + 封装配置表） */
  | 'FROZEN_ENCODING_RULES'
  /** 正式订正记录（`bclass_regen.json`） */
  | 'FORMAL_CORRECTION_RECORD'
  /** 已确认测试期望（既有测试文件中的既有断言） */
  | 'CONFIRMED_TEST_EXPECTATION'
  /** 无法确定正确期望 */
  | 'UNRESOLVED'

/** expectedPn 的系列依据；raw PN 不在此集合中。 */
export type ExpectedSeriesBasis =
  | 'DESCRIPTION_EXPLICIT'
  | 'FORMAL_CORRECTION_RECORD'
  | 'CONFIRMED_TEST_EXPECTATION'
  | null

/** 一条原始记录（只读源数据 + provenance） */
export interface RawRecord {
  /** 稳定 caseId：`<source>#<locator>` */
  caseId: string
  source: AuditSourceId
  /** 源内定位：rownum 或 1-based 行序 */
  locator: string
  /** 原始料号单元格文本（可能为合并单元格） */
  pn: string
  /** 原始描述文本 */
  desc: string
  brand: string
  /** 订正记录中的被订正字段（仅 `bclass_regen.json`） */
  correctionField?: string
  /** 是否来自正式订正记录 */
  isCorrection: boolean
}

/** 由冻结规则解码/编码的料号结构 */
export interface PnBreakdown {
  pn: string
  series: 'GR' | 'AG'
  size: string
  tolCode: string
  tolText: string
  valueCode: string
  resistance: number
  /** 包装码（T + SPQ，如 TA/TB/T5/T4） */
  packaging: string
}

/** 独立描述观测：只用与实现无关的窄规则读出「封装 / 阻值 / 精度」 */
export interface DescObservation {
  size: string | null
  /** 命中的封装文本（含可选的 R 前缀，用于排除误读） */
  sizeToken: string | null
  ohm: number | null
  valueToken: string | null
  tolerance: string | null
  tolToken: string | null
}

/** 审计记录：原始记录 + 分类裁决 + 期望值来源 */
export interface AuditRecord extends RawRecord {
  classification: AuditClass
  reason: string
  /** 合并单元格内列出的全部料号（去重后） */
  mergedPns: string[]
  /** raw PN 的结构，仅作为 evidence / conflict source，绝不参与普通记录 expectedPn 重建。 */
  rawBreakdown: PnBreakdown | null
  /** 已独立确认的 expectedPn 结构；未确认时为 null。 */
  breakdown: PnBreakdown | null
  observation: DescObservation
  /** 仅当 basis 非 UNRESOLVED 时非空 */
  expectedPn: string | null
  basis: ExpectedPnBasis
  /** expectedPn 系列的独立依据；raw PN 不得作为该字段值。 */
  seriesBasis: ExpectedSeriesBasis
  /** UNRESOLVED 原因 */
  unresolved: string | null
  /** 需要产品决策的条目（不计入 verified coverage） */
  productDecision: string | null
}

/** 审计汇总 */
export interface AuditSummary {
  rowsBySource: Record<string, number>
  totalRows: number
  byClassification: Record<AuditClass, number>
  byBasis: Record<ExpectedPnBasis, number>
  /** 可进入用例的已核实记录数 */
  verified: number
  /** 无法确定期望的记录数 */
  unresolved: number
  /** 全部不同料号数（按主料号统计） */
  distinctPns: number
  /** 已核实记录覆盖的不同料号数 */
  verifiedDistinctPns: number
  /** 需要产品决策的条目摘要 */
  productDecisions: string[]
}

/** 审计结果 */
export interface AuditResult {
  records: AuditRecord[]
  summary: AuditSummary
  /** 可进入用例的已核实记录（expectedPn 非空） */
  verifiedRecords: AuditRecord[]
  /** caseId → 记录 */
  byCaseId: Map<string, AuditRecord>
}

/** 单个维度目标 */
export interface DimensionTarget {
  key: string
  dimension: string
  value: string
  weight: number
  /** 提供该目标的已核实 caseId（排序后） */
  contributorCaseIds: string[]
}

/** 代表 PN 选取结果中的单个入选项 */
export interface SelectedPn {
  pn: string
  breakdown: PnBreakdown
  /** 该 PN 具备的全部维度键 */
  dimensionKeys: string[]
  /** 入选时新增覆盖的目标键 */
  newTargetKeys: string[]
  coverageWeight: number
  applicableTemplateIds: string[]
  /** 提供该 PN 证据的记录（排序后） */
  evidenceCaseIds: string[]
  isCorrection: boolean
  reason: string
}

/** 代表 PN 选取结果 */
export interface RepresentativeSelection {
  dimensionTargets: DimensionTarget[]
  selected: SelectedPn[]
  notSelected: Array<{ pn: string; reason: string }>
  /** 确定性指纹：入选 PN 排序拼接 */
  deterministicKey: string
}

/** 共享描述模板 */
export interface DescTemplate {
  templateId: string
  /** 模板来源：真实记录 caseId 清单（provenance，由 resolveTemplateSources 回填） */
  sourceCaseIds: string[]
  /** 来源形态指纹（真实描述数字化后的形态，可多条） */
  sourceShapes: string[]
  formatTraits: string
  requiredFields: ReadonlyArray<TemplateField>
  optionalFields: ReadonlyArray<TemplateField>
  /** 该模板的适用性判定（不做无条件笛卡尔积） */
  applicability: (bd: PnBreakdown) => boolean
  /** 适用性说明 */
  applicabilityText: string
  formatter: (bd: PnBreakdown, ctx: TemplateRenderContext) => string
}

/** 模板可参数化的语义字段 */
export type TemplateField = 'series' | 'size' | 'value' | 'tolerance' | 'power' | 'voltage'

/** 模板渲染上下文（仅提供与冻结规则同源的派生文本） */
export interface TemplateRenderContext {
  /** `power` 字段文本（来自封装配置表派生） */
  powerText: string
}

/** 用例类型 */
export type PnCaseKind = 'original' | 'template' | 'boundary'

/** 用例期望形态 */
export type CaseExpectation = 'EXACT_PN' | 'PARSE_NULL'

/** 单条参数化用例 */
export interface PnCase {
  caseId: string
  kind: PnCaseKind
  /** 该用例涉及的模板 id（合并执行时保留全部 provenance） */
  templateIds: string[]
  /** provenance：源记录 caseId、模板 id 或边界案例来源说明（合并时全部保留） */
  source: string
  input: string
  expectation: CaseExpectation
  /** EXACT_PN 用例的期望料号 */
  expectedPn: string | null
  /** 解析阶段的期望封装（默认与 expectedSpec.package_ 相同） */
  expectedParsedPackage: string
  /** EXACT_PN 用例的期望解析字段 */
  expectedSpec: ExpectedSpec | null
  /** 生成阶段的显式配置（描述未提供的字段由测试显式给出，不让 parser 猜） */
  genConfig: GenConfig
  /** 用例说明 */
  note: string
}

/** 期望解析字段 */
export interface ExpectedSpec {
  package_: string
  resistance: number
  tolerance: string
}

/** 生成阶段显式配置 */
export interface GenConfig {
  series: 'GR' | 'AG'
  /** 描述缺失封装时使用的显式封装（来自代表 PN 的权威解码） */
  package_: string
  /** PN 编码不含功率：生成时固定 0，功率仅作 capability 过滤，另由解析字段断言覆盖 */
  power: 0
  unitless: false
}

/** PN 测试组 */
export interface PnGroup {
  groupId: string
  expectedPn: string
  expectedSpec: ExpectedSpec
  genConfig: GenConfig
  selectionReason: string
  provenance: {
    caseIds: string[]
    sources: string[]
    correction: boolean
    templates: string[]
  }
  cases: PnCase[]
  /** 因不满足 applicability 而跳过渲染的模板 id（进入覆盖报告） */
  notApplicableTemplateIds: string[]
}

/** 覆盖报告 */
export interface CoverageReport {
  generatedAt: string
  deterministicKey: string
  sourceRows: Array<{ source: AuditSourceId; rows: number }>
  audit: {
    totalRows: number
    byClassification: Record<AuditClass, number>
    byBasis: Record<ExpectedPnBasis, number>
    verified: number
    unresolved: number
    distinctPns: number
    verifiedDistinctPns: number
    productDecisions: string[]
  }
  templates: Array<{
    templateId: string
    sourceCaseIds: string[]
    sourceShapes: string[]
    requiredFields: string[]
    optionalFields: string[]
    applicabilityText: string
    /** catalogued template 在代表 PN 上实际适用的 PN-template pair 数。 */
    applicablePnPairCount: number
    /** 因 applicability 被跳过的次数 */
    notApplicableCount: number
  }>
  representative: {
    count: number
    dimensionTargets: number
    deterministicKey: string
    entries: Array<{
      pn: string
      reason: string
      coverageWeight: number
      newTargetKeys: string[]
      evidenceCaseIds: string[]
      templates: string[]
    }>
    notSelectedCount: number
  }
  productCoverage: Array<{ dimension: string; values: string[] }>
  perGroup: Array<{
    groupId: string
    expectedPn: string
    originalCases: number
    generatedCases: number
    specialCases: number
    templates: string[]
    notApplicableTemplateIds: string[]
  }>
  caseTotals: {
    original: number
    generated: number
    special: number
    total: number
  }
  /** 固定统计口径：模板、用例与测试结构不得混为同一覆盖数量。 */
  coverageTotals: {
    rawRecords: number
    verifiedRecords: number
    unresolvedRecords: number
    cataloguedTemplates: number
    applicablePnTemplatePairs: number
    executedGeneratedCases: number
    representativePns: number
    originalPnCases: number
    generatedPnCases: number
    specialPnCases: number
    abnormalPnCases: number
    auditEvidenceTests: number
    structuralReportMetaTests: number
    existingContractTests: number
    slashPnCells: {
      total: number
      distinctMultiPnRows: number
      duplicateSamePnCells: number
    }
  }
  execution: {
    normal: number
    abnormal: number
  }
  /** 异常契约用例清单（既有契约的显式断言） */
  abnormalCases: Array<{
    groupId: string
    caseId: string
    input: string
    expectation: CaseExpectation
    note: string
  }>
  /** 以「已确认测试期望」为依据的用例数与来源 */
  confirmedExpectationCases: Array<{ groupId: string; caseId: string; source: string; pn: string }>
  /** 未解决项汇总 */
  unresolved: {
    count: number
    byClassification: Record<AuditClass, number>
    samples: Array<{ caseId: string; pn: string; classification: AuditClass; reason: string }>
  }
  /** 代表组中不具备模板生成的 PN（模板不适用的极端情形） */
  templateNotApplicable: Array<{ groupId: string; templateId: string; applicabilityText: string }>
  /** 缺少 expectedPn 依据的记录数 */
  missingExpectedBasis: number
  /** 执行失败（由 spec 回填） */
  executionFailures: string[]
  /** 无候选（由 spec 回填：生成阶段返回空） */
  noCandidate: string[]
}
