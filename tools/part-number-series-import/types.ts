import type { PartCategory, PartDatabaseEntry } from '../../src/domain/part-number/types'

export type ImportStatus = 'READY' | 'PARTIAL' | 'BLOCKED'
export type SourceOrigin = 'OFFICIAL_URL' | 'USER_PROVIDED_OFFICIAL'
export type ExtractionMethod =
  | 'PDF_TEXT'
  | 'PDF_TEXT_AND_PAGE_REVIEW'
  | 'PAGE_VISUALLY_VERIFIED'
  | 'HTML_TEXT'
  | 'MANUAL_TRANSCRIPTION'
  | 'OCR_UNVERIFIED'

export interface EvidenceRef {
  sourceId: string
  locator: string
}

export interface SeriesSource {
  sourceId: string
  path: string
  url?: string
  title: string
  revision: string | null
  scope: string
  origin: SourceOrigin
  /** 可选的输入期望哈希；实际哈希由 prepare 读取原件计算。 */
  sha256?: string
}

export interface GrammarSegment {
  position: number
  label: string
  meaning: string
  /** 仅记录来源中观察到的码值，不声明其集合完整。 */
  observedCodes: string[]
}

export interface GrammarNamingExample {
  rawText: string
  sourceRef: EvidenceRef
}

export interface CodingRuleEvidence {
  evidenceId: string
  sourceRef: EvidenceRef
  extractionMethod: ExtractionMethod
  applicability: string
  segments: GrammarSegment[]
  constraints: string[]
  namingExamples: GrammarNamingExample[]
}

export interface FieldEvidence {
  field: string
  rawValue: string
  normalizedValue: string
  unit: string | null
  sourceRef: EvidenceRef
}

export type DirectSkuEvidenceKind = 'PRODUCT_ROW' | 'PRODUCT_DATASHEET' | 'LABEL_OR_CURVE_EXAMPLE'

export interface DirectSkuEvidence {
  evidenceId: string
  kind: DirectSkuEvidenceKind
  extractionMethod: ExtractionMethod
  partNumber: string
  partNumberRef: EvidenceRef
  fields: FieldEvidence[]
}

export interface NamingExampleEvidence {
  evidenceId: string
  kind: 'NAMING_EXAMPLE'
  extractionMethod: ExtractionMethod
  rawText: string
  sourceRef: EvidenceRef
}

export type SkuEvidence = DirectSkuEvidence | NamingExampleEvidence

export type SkuCoverageClaim =
  | { kind: 'OBSERVED_SUBSET' }
  | {
      kind: 'SOURCE_COMPLETE'
      sourceRef: EvidenceRef
      /** 完整性的自然语言声明；单独存在不足以证明完整性。 */
      statement: string
      /** 声明所覆盖的**明确范围**（如「承认书 7.x 全部产品行」），不得为空泛描述。 */
      completeSkuScopeStatement: string
      /** 该完整 SKU 清单/表格在资料中的具体定位（章节或表号）。 */
      declaredSkuListLocator: string
      extractionComplete: boolean
      /** 缺页 / OCR / 提取失败等阻断项；**非空即不得宣称完整**。 */
      extractionBlockers: string[]
    }

export interface ParserBinding {
  mode: 'EXACT_ONLY' | 'SOURCE_GRAMMAR'
  adapterPath: string
  grammarEvidenceIds: string[]
}

export interface SeriesImportManifest {
  schemaVersion: 1
  seriesKey: string
  manufacturer: string
  category: PartCategory
  series: string
  scope: string
  skuCoverageClaim: SkuCoverageClaim
  sources: SeriesSource[]
  parserBinding: ParserBinding
  grammarEvidence: CodingRuleEvidence[]
  skuEvidence: SkuEvidence[]
}

export interface NormalizedSeriesImportManifest extends Omit<SeriesImportManifest, 'sources'> {
  sources: Array<Omit<SeriesSource, 'sha256'> & { sha256: string | null; declaredSha256: string | null }>
}

export interface NormalizedSourceMetadata {
  sourceId: string
  path: string
  url: string | null
  title: string
  revision: string | null
  scope: string
  origin: SourceOrigin
  sha256: string | null
  expectedSha256: string | null
  byteLength: number | null
  status: 'READY' | 'BLOCKED'
  reasonCode?: string
}

export interface ConfirmedFieldEvidence {
  field: string
  facts: FieldEvidence[]
}

export interface ConfirmedSkuRecord {
  normalizedPartNumber: string
  observedPartNumbers: string[]
  evidenceIds: string[]
  kinds: DirectSkuEvidenceKind[]
  fields: ConfirmedFieldEvidence[]
}

export interface ImportGap {
  code: string
  detail: string
  evidenceId?: string
}

export interface SeriesImportReport {
  reportVersion: 1
  manifestFingerprint: string
  seriesKey: string
  status: ImportStatus
  normalizedSourceMetadata: {
    manufacturer: string
    category: PartCategory
    series: string
    scope: string
    sources: NormalizedSourceMetadata[]
  }
  parserCoverage: {
    status: ImportStatus
    mode: ParserBinding['mode']
    adapterPath: string
    grammarEvidenceIds: string[]
    gaps: ImportGap[]
  }
  codingRuleEvidence: {
    status: ImportStatus
    records: CodingRuleEvidence[]
    gaps: ImportGap[]
  }
  confirmedSkuEvidence: {
    status: ImportStatus
    coverage: 'OBSERVED_SUBSET' | 'SOURCE_COMPLETE'
    records: ConfirmedSkuRecord[]
    exclusions: Array<{ evidenceId: string; reasonCode: string }>
    conflicts: Array<{ normalizedPartNumber: string; evidenceIds: string[]; fields: string[] }>
    gaps: ImportGap[]
  }
  corpusCases: Array<{
    caseId: string
    kind: 'CONFIRMED_EXACT_PN' | 'GRAMMAR_NAMING_EXAMPLE'
    rawValue: string
    membership: 'CONFIRMED' | 'UNCONFIRMED'
    evidenceIds: string[]
  }>
  catalogProposal: {
    status: 'DEFERRED'
    entries: PartDatabaseEntry[]
  }
  importResult: {
    status: ImportStatus
    confirmedPartNumbers: string[]
    conflicts: Array<{ normalizedPartNumber: string; evidenceIds: string[]; fields: string[] }>
    gaps: ImportGap[]
    acquisitionRequests: Array<{ seriesKey: string; reason: string; requiredEvidence: string[] }>
  }
}
