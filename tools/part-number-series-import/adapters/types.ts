import type { PartCategory } from '../../../src/domain/part-number/types'

/**
 * Series Import adapter v1（SI-2）。
 *
 * adapter 是**来源侧**声明，不是 parser，也不参与 runtime：
 * - 它把该系列的官方 grammar（码表分段）与**来源派生的 expected**固化成数据；
 * - `confirmedPartNumbers` 只来自 manifest 的直接 SKU 证据 / import result，
 *   **不得**由 parser 解析结果生成，也不得由码表笛卡尔组合生成；
 * - `readGrammar()` 按官方码表解码，与 parser 实现无关，用于表达
 *   「grammar 可读」与「membership 已确认」这两个**可分离**的层次。
 *
 * corpus 消费 adapter 的 expected，再对真实注册的 `ManufacturerRule` 做断言；
 * expected 不允许从 parser/generator 实际输出回填。
 */
export type AdapterNegativeKind =
  | 'UNPROVEN_COMBINATION'
  | 'MATRIX_DERIVED_UNCONFIRMED'
  | 'MISSING_SEGMENT'
  | 'EXTRA_SEGMENT'
  | 'UNKNOWN_CODE'
  | 'UNSUPPORTED_CODE'
  | 'CATEGORY_ISOLATION'
  /**
   * 非官方、但运行时**仍兼容解析**的码。
   * 这类反例只断言「不被官方 grammar 接受」，**不得**断言「不被 parser 识别」：
   * 运行时兼容集合与官方 grammar 是两个分别表达的集合。
   */
  | 'NON_OFFICIAL_COMPAT'

export interface AdapterGrammarSegment {
  position: number
  label: string
  meaning: string
  /** 来源中**逐字观察到**的码值；不宣称是完整 allowed-values 集合。 */
  observedCodes: string[]
}

export interface AdapterEvidenceRef {
  /** 证据所在 manifest 文件名（series-import 证据目录下） */
  manifest: string
  evidenceId: string
  locator: string
}

export interface AdapterPositiveCase {
  caseId: string
  partNumber: string
  evidence: AdapterEvidenceRef
  expected: {
    manufacturer: string
    series: string
    category: PartCategory
    /** 键为 `ParsedParam.name`；值取自来源，不取自 parser 输出 */
    params: Record<string, string>
  }
}

export interface AdapterNegativeCase {
  caseId: string
  partNumber: string
  kind: AdapterNegativeKind
  reason: string
}

export interface AdapterGrammarRead {
  position: number
  label: string
  code: string
}

export interface SeriesAdapter {
  seriesKey: string
  manufacturer: string
  category: PartCategory
  series: string
  parserCoverage: {
    mode: 'EXACT_ONLY' | 'SOURCE_GRAMMAR' | 'SPARSE_MATRIX'
    /** 当前运行时 parser / RuleCore 路径；来源 manifest 的 parserBinding 保留其历史导入契约。 */
    adapterPath: string
    /** 当前 parser 实际支持的布局描述 */
    supportedLayouts: string[]
    /** 已知未覆盖 / 来源差异，只登记不臆断 */
    unsupportedNotes: string[]
  }
  grammar: AdapterGrammarSegment[]
  /** 来源确认的完整 PN 集合（直接证据集合；可为空） */
  confirmedPartNumbers: string[]
  positiveCases: AdapterPositiveCase[]
  negativeCases: AdapterNegativeCase[]
  /** 按官方码表解码；不符合该系列布局返回 null。与 parser 实现无关。 */
  readGrammar(partNumber: string): AdapterGrammarRead[] | null
}
