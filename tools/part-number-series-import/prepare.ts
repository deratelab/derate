import { canonicalRuleBindingPath } from './rule-binding-path'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { isExternalEvidence, readEvidenceFile } from './evidence-paths'
import type { PartCategory } from '../../src/domain/part-number/types'
import type {
  CodingRuleEvidence,
  ConfirmedSkuRecord,
  DirectSkuEvidence,
  DirectSkuEvidenceKind,
  EvidenceRef,
  ExtractionMethod,
  FieldEvidence,
  ImportGap,
  ImportStatus,
  NormalizedSeriesImportManifest,
  NormalizedSourceMetadata,
  SeriesImportManifest,
  SeriesImportReport,
  SkuCoverageClaim,
  SkuEvidence,
  SourceOrigin
} from './types'

const EXTRACTION_METHODS: readonly ExtractionMethod[] = [
  'PDF_TEXT',
  'PDF_TEXT_AND_PAGE_REVIEW',
  'PAGE_VISUALLY_VERIFIED',
  'HTML_TEXT',
  'MANUAL_TRANSCRIPTION',
  'OCR_UNVERIFIED'
]
const DIRECT_SKU_KINDS: readonly DirectSkuEvidenceKind[] = [
  'PRODUCT_ROW',
  'PRODUCT_DATASHEET',
  'LABEL_OR_CURVE_EXAMPLE'
]

export class SeriesImportInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SeriesImportInputError'
  }
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new SeriesImportInputError(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function string(value: unknown, label: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && value.trim().length === 0)) {
    throw new SeriesImportInputError(`${label} must be a non-empty string`)
  }
  return value
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new SeriesImportInputError(`${label} must be an array`)
  return value.map((item, index) => string(item, `${label}[${index}]`, true))
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new SeriesImportInputError(`${label} must be an array`)
  return value
}

function enumValue<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new SeriesImportInputError(`${label} has unsupported value`)
  }
  return value as T
}

function parseEvidenceRef(value: unknown, label: string): EvidenceRef {
  const input = object(value, label)
  return {
    sourceId: string(input.sourceId, `${label}.sourceId`),
    locator: string(input.locator, `${label}.locator`)
  }
}

function parseFieldEvidence(value: unknown, label: string): FieldEvidence {
  const input = object(value, label)
  if (Object.prototype.hasOwnProperty.call(input, 'partNumber')) {
    throw new SeriesImportInputError(`${label} cannot contain partNumber`)
  }
  const unitValue = input.unit
  if (unitValue !== null && typeof unitValue !== 'string') {
    throw new SeriesImportInputError(`${label}.unit must be a string or null`)
  }
  return {
    field: string(input.field, `${label}.field`),
    rawValue: string(input.rawValue, `${label}.rawValue`, true),
    normalizedValue: string(input.normalizedValue, `${label}.normalizedValue`, true),
    unit: unitValue,
    sourceRef: parseEvidenceRef(input.sourceRef, `${label}.sourceRef`)
  }
}

function parseManifest(value: unknown): SeriesImportManifest {
  const input = object(value, 'manifest')
  if (input.schemaVersion !== 1) throw new SeriesImportInputError('schemaVersion must be 1')
  const category = enumValue(input.category, ['inductor', 'resistor', 'mlcc'] as const, 'category') as PartCategory

  const sources = array(input.sources, 'sources').map((item, index) => {
    const label = `sources[${index}]`
    const source = object(item, label)
    const origin = enumValue(source.origin, ['OFFICIAL_URL', 'USER_PROVIDED_OFFICIAL'] as const, `${label}.origin`) as SourceOrigin
    const revision = source.revision
    if (revision !== null && typeof revision !== 'string') {
      throw new SeriesImportInputError(`${label}.revision must be a string or null`)
    }
    const sha256 = source.sha256
    if (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(sha256))) {
      throw new SeriesImportInputError(`${label}.sha256 must be a 64-character SHA-256`)
    }
    const url = source.url === undefined ? undefined : string(source.url, `${label}.url`)
    if (url !== undefined && !/^https?:\/\//i.test(url)) {
      throw new SeriesImportInputError(`${label}.url must use http or https`)
    }
    if (origin === 'OFFICIAL_URL' && url === undefined) {
      throw new SeriesImportInputError(`${label}.url is required for OFFICIAL_URL sources`)
    }
    return {
      sourceId: string(source.sourceId, `${label}.sourceId`),
      path: string(source.path, `${label}.path`),
      ...(url ? { url } : {}),
      title: string(source.title, `${label}.title`),
      revision,
      scope: string(source.scope, `${label}.scope`),
      origin,
      ...(typeof sha256 === 'string' ? { sha256: sha256.toUpperCase() } : {})
    }
  })
  if (sources.length === 0) throw new SeriesImportInputError('sources must contain at least one source')
  if (new Set(sources.map((source) => source.sourceId)).size !== sources.length) {
    throw new SeriesImportInputError('sourceId values must be unique')
  }

  const grammarEvidence: CodingRuleEvidence[] = array(input.grammarEvidence, 'grammarEvidence').map((item, index) => {
    const label = `grammarEvidence[${index}]`
    const evidence = object(item, label)
    if (Object.prototype.hasOwnProperty.call(evidence, 'partNumber')) {
      throw new SeriesImportInputError(`${label} cannot contain partNumber; grammar does not prove SKU membership`)
    }
    const segments = array(evidence.segments, `${label}.segments`).map((segmentValue, segmentIndex) => {
      const segmentLabel = `${label}.segments[${segmentIndex}]`
      const segment = object(segmentValue, segmentLabel)
      if (!Number.isInteger(segment.position) || (segment.position as number) < 1) {
        throw new SeriesImportInputError(`${segmentLabel}.position must be a positive integer`)
      }
      return {
        position: segment.position as number,
        label: string(segment.label, `${segmentLabel}.label`),
        meaning: string(segment.meaning, `${segmentLabel}.meaning`),
        observedCodes: stringArray(segment.observedCodes, `${segmentLabel}.observedCodes`)
      }
    })
    const namingExamples = array(evidence.namingExamples, `${label}.namingExamples`).map((exampleValue, exampleIndex) => {
      const exampleLabel = `${label}.namingExamples[${exampleIndex}]`
      const example = object(exampleValue, exampleLabel)
      if (Object.prototype.hasOwnProperty.call(example, 'partNumber')) {
        throw new SeriesImportInputError(`${exampleLabel} cannot turn a grammar example into a partNumber`)
      }
      return {
        rawText: string(example.rawText, `${exampleLabel}.rawText`),
        sourceRef: parseEvidenceRef(example.sourceRef, `${exampleLabel}.sourceRef`)
      }
    })
    return {
      evidenceId: string(evidence.evidenceId, `${label}.evidenceId`),
      sourceRef: parseEvidenceRef(evidence.sourceRef, `${label}.sourceRef`),
      extractionMethod: enumValue(evidence.extractionMethod, EXTRACTION_METHODS, `${label}.extractionMethod`),
      applicability: string(evidence.applicability, `${label}.applicability`),
      segments,
      constraints: stringArray(evidence.constraints, `${label}.constraints`),
      namingExamples
    }
  })

  const skuEvidence: SkuEvidence[] = array(input.skuEvidence, 'skuEvidence').map((item, index) => {
    const label = `skuEvidence[${index}]`
    const evidence = object(item, label)
    const kind = string(evidence.kind, `${label}.kind`)
    if (kind === 'NAMING_EXAMPLE') {
      if (Object.prototype.hasOwnProperty.call(evidence, 'partNumber') || Object.prototype.hasOwnProperty.call(evidence, 'fields')) {
        throw new SeriesImportInputError(`${label} NAMING_EXAMPLE cannot contain confirmed SKU fields`)
      }
      return {
        evidenceId: string(evidence.evidenceId, `${label}.evidenceId`),
        kind,
        extractionMethod: enumValue(evidence.extractionMethod, EXTRACTION_METHODS, `${label}.extractionMethod`),
        rawText: string(evidence.rawText, `${label}.rawText`),
        sourceRef: parseEvidenceRef(evidence.sourceRef, `${label}.sourceRef`)
      }
    }
    const directKind = enumValue(kind, DIRECT_SKU_KINDS, `${label}.kind`)
    if (Object.prototype.hasOwnProperty.call(evidence, 'segments') || Object.prototype.hasOwnProperty.call(evidence, 'namingExamples')) {
      throw new SeriesImportInputError(`${label} direct SKU evidence cannot contain grammar segments`)
    }
    const partNumber = string(evidence.partNumber, `${label}.partNumber`)
    if (partNumber.trim() !== partNumber) {
      throw new SeriesImportInputError(`${label}.partNumber cannot contain leading or trailing whitespace`)
    }
    return {
      evidenceId: string(evidence.evidenceId, `${label}.evidenceId`),
      kind: directKind,
      extractionMethod: enumValue(evidence.extractionMethod, EXTRACTION_METHODS, `${label}.extractionMethod`),
      partNumber,
      partNumberRef: parseEvidenceRef(evidence.partNumberRef, `${label}.partNumberRef`),
      fields: array(evidence.fields, `${label}.fields`).map((fact, factIndex) => parseFieldEvidence(fact, `${label}.fields[${factIndex}]`))
    }
  })

  const allEvidenceIds = [...grammarEvidence.map((item) => item.evidenceId), ...skuEvidence.map((item) => item.evidenceId)]
  if (new Set(allEvidenceIds).size !== allEvidenceIds.length) {
    throw new SeriesImportInputError('evidenceId values must be unique')
  }

  const claimValue = object(input.skuCoverageClaim, 'skuCoverageClaim')
  let skuCoverageClaim: SkuCoverageClaim
  if (claimValue.kind === 'OBSERVED_SUBSET') {
    skuCoverageClaim = { kind: 'OBSERVED_SUBSET' }
  } else if (claimValue.kind === 'SOURCE_COMPLETE') {
    if (typeof claimValue.extractionComplete !== 'boolean') {
      throw new SeriesImportInputError('skuCoverageClaim.extractionComplete must be boolean')
    }
    skuCoverageClaim = {
      kind: 'SOURCE_COMPLETE',
      sourceRef: parseEvidenceRef(claimValue.sourceRef, 'skuCoverageClaim.sourceRef'),
      statement: string(claimValue.statement, 'skuCoverageClaim.statement'),
      // 允许空串：缺失绑定在求值阶段降级为 PARTIAL 并产生明确 gap/acquisition request，
      // 而不是抛错中断整次 prepare。
      completeSkuScopeStatement: string(claimValue.completeSkuScopeStatement, 'skuCoverageClaim.completeSkuScopeStatement', true),
      declaredSkuListLocator: string(claimValue.declaredSkuListLocator, 'skuCoverageClaim.declaredSkuListLocator', true),
      extractionComplete: claimValue.extractionComplete,
      extractionBlockers: stringArray(claimValue.extractionBlockers, 'skuCoverageClaim.extractionBlockers')
    }
  } else {
    throw new SeriesImportInputError('skuCoverageClaim.kind is unsupported')
  }

  const parserValue = object(input.parserBinding, 'parserBinding')
  const parserBinding = {
    mode: enumValue(parserValue.mode, ['EXACT_ONLY', 'SOURCE_GRAMMAR'] as const, 'parserBinding.mode'),
    adapterPath: string(parserValue.adapterPath, 'parserBinding.adapterPath'),
    grammarEvidenceIds: stringArray(parserValue.grammarEvidenceIds, 'parserBinding.grammarEvidenceIds')
  }
  if (new Set(parserBinding.grammarEvidenceIds).size !== parserBinding.grammarEvidenceIds.length) {
    throw new SeriesImportInputError('parserBinding.grammarEvidenceIds must be unique')
  }
  if (parserBinding.grammarEvidenceIds.some((id) => !grammarEvidence.some((evidence) => evidence.evidenceId === id))) {
    throw new SeriesImportInputError('parserBinding references unknown grammar evidence')
  }
  if (parserBinding.mode === 'SOURCE_GRAMMAR' && parserBinding.grammarEvidenceIds.length === 0) {
    throw new SeriesImportInputError('SOURCE_GRAMMAR requires explicit grammarEvidenceIds')
  }

  return {
    schemaVersion: 1,
    seriesKey: string(input.seriesKey, 'seriesKey'),
    manufacturer: string(input.manufacturer, 'manufacturer'),
    category,
    series: string(input.series, 'series'),
    scope: string(input.scope, 'scope'),
    skuCoverageClaim,
    sources,
    parserBinding,
    grammarEvidence,
    skuEvidence
  }
}

function normalizedRelativePath(value: string): string | null {
  const forwardSlashes = value.replace(/\\/g, '/')
  if (forwardSlashes.startsWith('/') || /^[A-Za-z]:/.test(forwardSlashes)) return null
  const parts = forwardSlashes.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.length === 0 || parts.includes('..')) return null
  return parts.join('/')
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)
}

function sourceFile(frontendRoot: string, relativePath: string): { path: string; bytes: Buffer } | null {
  const normalized = normalizedRelativePath(relativePath)
  if (!normalized || normalized.includes(':') || normalized.includes('\0')) return null
  if (isExternalEvidence(normalized)) {
    return { path: normalized, bytes: readEvidenceFile(normalized, process.env, frontendRoot) }
  }
  const root = realpathSync(frontendRoot)
  const candidate = path.resolve(root, ...normalized.split('/'))
  if (!isInside(root, candidate)) return null
  let resolved: string
  try {
    resolved = realpathSync(candidate)
    if (!isInside(root, resolved) || !statSync(resolved).isFile()) return null
  } catch {
    return null
  }
  const realRelative = path.relative(root, resolved)
  if (isExternalEvidence(realRelative)) {
    return { path: normalized, bytes: readEvidenceFile(realRelative, process.env, frontendRoot) }
  }
  try {
    return { path: normalized, bytes: readFileSync(resolved) }
  } catch {
    return null
  }
}

function resolveRepoFile(frontendRoot: string, relativePath: string): string | null {
  const normalized = normalizedRelativePath(relativePath)
  if (!normalized) return null
  const root = realpathSync(frontendRoot)
  const candidate = path.resolve(root, ...normalized.split('/'))
  if (!isInside(root, candidate)) return null
  try {
    const resolved = realpathSync(candidate)
    return isInside(root, resolved) && statSync(resolved).isFile() ? normalized : null
  } catch {
    return null
  }
}

function stableJson(value: unknown): string {
  return JSON.stringify(value)
}

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex').toUpperCase()
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function uniqueGaps(gaps: ImportGap[]): ImportGap[] {
  const found = new Map<string, ImportGap>()
  for (const gap of gaps) {
    const key = `${gap.code}\u0000${gap.evidenceId ?? ''}\u0000${gap.detail}`
    found.set(key, gap)
  }
  return [...found.values()].sort((left, right) =>
    compareText(`${left.code}:${left.evidenceId ?? ''}:${left.detail}`, `${right.code}:${right.evidenceId ?? ''}:${right.detail}`)
  )
}

function factsForEvidence(evidence: DirectSkuEvidence, sourceReady: (reference: EvidenceRef) => boolean): FieldEvidence[] {
  return evidence.fields.filter((fact) => sourceReady(fact.sourceRef))
}

/**
 * 字段事实的可比较键：**归一化值与单位必须成对比较**。
 *
 * 只比较数值会把 `50 / VDC` 与 `50 / mV` 判成一致。Series Import 不具备跨单位换算契约，
 * 因此单位不同的同数值事实视为**冲突**（无法证明等价），而不是静默取其一。
 */
function comparableFactKey(fact: FieldEvidence): string {
  return `${fact.normalizedValue}\u0000${fact.unit ?? ''}`
}

/**
 * 将单份结构化来源转录准备为规范化 manifest 与确定性报告。
 * 仅直接完整 PN 证据能进入 confirmed 集合；grammar/naming example 永不生成 SKU。
 */
export function prepareSeriesImport(input: unknown, frontendRoot: string): {
  normalizedManifest: NormalizedSeriesImportManifest
  report: SeriesImportReport
} {
  const manifest = parseManifest(input)
  const sourceMetadata: NormalizedSourceMetadata[] = manifest.sources.map((source): NormalizedSourceMetadata => {
    const resolved = sourceFile(frontendRoot, source.path)
    if (!resolved) {
      return {
        sourceId: source.sourceId,
        path: normalizedRelativePath(source.path) ?? source.path.replace(/\\/g, '/'),
        url: source.url ?? null,
        title: source.title,
        revision: source.revision,
        scope: source.scope,
        origin: source.origin,
        sha256: null,
        expectedSha256: source.sha256 ?? null,
        byteLength: null,
        status: 'BLOCKED',
        reasonCode: normalizedRelativePath(source.path) ? 'SOURCE_FILE_UNAVAILABLE_OR_OUTSIDE_ROOT' : 'SOURCE_PATH_UNSAFE'
      }
    }
    const actualHash = sha256(resolved.bytes)
    // 来源字节可得即必须声明 hash：未声明 hash 不得进入 READY，否则后续 evidence 无法绑定到固定字节。
    if (!source.sha256) {
      return {
        sourceId: source.sourceId,
        path: resolved.path,
        url: source.url ?? null,
        title: source.title,
        revision: source.revision,
        scope: source.scope,
        origin: source.origin,
        sha256: actualHash,
        expectedSha256: null,
        byteLength: resolved.bytes.byteLength,
        status: 'BLOCKED',
        reasonCode: 'SOURCE_HASH_UNDECLARED'
      }
    }
    const hashMatches = source.sha256 === actualHash
    return {
      sourceId: source.sourceId,
      path: resolved.path,
      url: source.url ?? null,
      title: source.title,
      revision: source.revision,
      scope: source.scope,
      origin: source.origin,
      sha256: actualHash,
      expectedSha256: source.sha256,
      byteLength: resolved.bytes.byteLength,
      status: hashMatches ? 'READY' : 'BLOCKED',
      ...(hashMatches ? {} : { reasonCode: 'SOURCE_HASH_MISMATCH' })
    }
  }).sort((left, right) => compareText(left.sourceId, right.sourceId))

  const sourceById = new Map(sourceMetadata.map((source) => [source.sourceId, source]))
  const sourceReady = (reference: EvidenceRef): boolean => {
    const source = sourceById.get(reference.sourceId)
    return Boolean(source && source.status === 'READY' && reference.locator.trim().length > 0)
  }

  const normalizedSources: NormalizedSeriesImportManifest['sources'] = manifest.sources
    .map((source) => {
      const metadata = sourceById.get(source.sourceId)
      return {
        sourceId: source.sourceId,
        path: metadata?.path ?? (normalizedRelativePath(source.path) ?? source.path.replace(/\\/g, '/')),
        ...(source.url ? { url: source.url } : {}),
        title: source.title,
        revision: source.revision,
        scope: source.scope,
        origin: source.origin,
        sha256: metadata?.sha256 ?? null,
        declaredSha256: source.sha256 ?? null
      }
    })
    .sort((left, right) => compareText(left.sourceId, right.sourceId))
  const normalizedManifest: NormalizedSeriesImportManifest = {
    ...manifest,
    sources: normalizedSources,
    grammarEvidence: [...manifest.grammarEvidence]
      .map((evidence) => ({
        ...evidence,
        segments: [...evidence.segments].sort((left, right) => left.position - right.position),
        constraints: [...evidence.constraints].sort(compareText),
        namingExamples: [...evidence.namingExamples].sort((left, right) => compareText(`${left.rawText}:${left.sourceRef.locator}`, `${right.rawText}:${right.sourceRef.locator}`))
      }))
      .sort((left, right) => compareText(left.evidenceId, right.evidenceId)),
    skuEvidence: [...manifest.skuEvidence]
      .map((evidence) =>
        evidence.kind === 'NAMING_EXAMPLE'
          ? evidence
          : {
              ...evidence,
              fields: [...evidence.fields].sort((left, right) => compareText(`${left.field}:${left.sourceRef.sourceId}:${left.sourceRef.locator}`, `${right.field}:${right.sourceRef.sourceId}:${right.sourceRef.locator}`))
            }
      )
      .sort((left, right) => compareText(left.evidenceId, right.evidenceId))
  }
  const manifestFingerprint = sha256(stableJson(normalizedManifest))

  const topGaps: ImportGap[] = []
  for (const source of sourceMetadata) {
    if (source.status !== 'BLOCKED') continue
    const reason = source.reasonCode ?? 'SOURCE_BLOCKED'
    const detail =
      reason === 'SOURCE_HASH_UNDECLARED'
        ? `${source.sourceId}: source bytes are readable but no SHA-256 was declared; evidence cannot be bound to fixed bytes`
        : reason === 'SOURCE_HASH_MISMATCH'
          ? `${source.sourceId}: actual source bytes do not match the declared SHA-256; dependent evidence cannot be confirmed`
          : `${source.sourceId}: source bytes are unavailable or the declared path is outside frontend-tauri`
    topGaps.push({ code: reason, detail })
  }

  const grammarGaps: ImportGap[] = []
  const validGrammarEvidence = manifest.grammarEvidence.filter((evidence) => {
    const valid = sourceReady(evidence.sourceRef) && evidence.extractionMethod !== 'OCR_UNVERIFIED'
    if (!valid) {
      const code = evidence.extractionMethod === 'OCR_UNVERIFIED' ? 'GRAMMAR_OCR_UNVERIFIED' : 'GRAMMAR_SOURCE_UNAVAILABLE'
      grammarGaps.push({ code, detail: `Coding-rule evidence ${evidence.evidenceId} is not source-verifiable`, evidenceId: evidence.evidenceId })
    }
    for (const example of evidence.namingExamples) {
      if (!sourceReady(example.sourceRef) || evidence.extractionMethod === 'OCR_UNVERIFIED') {
        grammarGaps.push({ code: 'GRAMMAR_EXAMPLE_SOURCE_UNAVAILABLE', detail: `Naming example in ${evidence.evidenceId} is not source-verifiable`, evidenceId: evidence.evidenceId })
      }
    }
    return valid
  })
  const parserGaps: ImportGap[] = []
  const adapterPath = resolveRepoFile(frontendRoot, canonicalRuleBindingPath(manifest.parserBinding.adapterPath))
  if (!adapterPath) {
    parserGaps.push({ code: 'PARSER_ADAPTER_UNAVAILABLE', detail: 'Declared parser adapter path is unavailable inside frontend-tauri' })
  }
  if (manifest.parserBinding.mode === 'EXACT_ONLY') {
    parserGaps.push({ code: 'PARSER_REMAINS_EXACT_ONLY', detail: 'Current binding declares exact-only parser coverage; source grammar does not imply parser support' })
  } else {
    for (const evidenceId of manifest.parserBinding.grammarEvidenceIds) {
      const evidence = manifest.grammarEvidence.find((item) => item.evidenceId === evidenceId)
      if (!evidence || !validGrammarEvidence.includes(evidence)) {
        parserGaps.push({ code: 'PARSER_GRAMMAR_BINDING_UNAVAILABLE', detail: `Parser grammar binding ${evidenceId} is not source-verifiable`, evidenceId })
      }
    }
    parserGaps.push({ code: 'PARSER_BINDING_NOT_EXECUTED', detail: 'Series Import prepare reports the declared binding and does not implement or execute a parser' })
  }
  const parserStatus: ImportStatus = adapterPath ? 'PARTIAL' : 'BLOCKED'

  const exclusions: Array<{ evidenceId: string; reasonCode: string }> = []
  const skuGaps: ImportGap[] = []
  /** 因 OCR_UNVERIFIED 被排除的直接 SKU 证据条数（用于阻止 SOURCE_COMPLETE 建立在未核对 OCR 上）。 */
  let ocrExcludedSkuEvidence = 0
  const directByPartNumber = new Map<string, Array<{ evidence: DirectSkuEvidence; fields: FieldEvidence[] }>>()
  const namingCorpusCases: SeriesImportReport['corpusCases'] = manifest.grammarEvidence.flatMap((evidence) =>
    evidence.namingExamples.map((example, index) => ({
      caseId: `${evidence.evidenceId}-naming-${index + 1}`,
      kind: 'GRAMMAR_NAMING_EXAMPLE' as const,
      rawValue: example.rawText,
      membership: 'UNCONFIRMED' as const,
      evidenceIds: [evidence.evidenceId]
    }))
  )
  for (const evidence of manifest.skuEvidence) {
    if (evidence.kind === 'NAMING_EXAMPLE') {
      const validSource = sourceReady(evidence.sourceRef) && evidence.extractionMethod !== 'OCR_UNVERIFIED'
      exclusions.push({ evidenceId: evidence.evidenceId, reasonCode: 'NAMING_EXAMPLE_NOT_SKU_MEMBERSHIP_EVIDENCE' })
      namingCorpusCases.push({
        caseId: evidence.evidenceId,
        kind: 'GRAMMAR_NAMING_EXAMPLE',
        rawValue: evidence.rawText,
        membership: 'UNCONFIRMED',
        evidenceIds: [evidence.evidenceId]
      })
      if (!validSource) {
        skuGaps.push({ code: 'NAMING_EXAMPLE_SOURCE_UNAVAILABLE', detail: 'Naming example is not source-verifiable and was not treated as SKU membership', evidenceId: evidence.evidenceId })
      }
      continue
    }

    const partSourceValid = sourceReady(evidence.partNumberRef)
    if (!partSourceValid) {
      exclusions.push({ evidenceId: evidence.evidenceId, reasonCode: 'SKU_SOURCE_UNAVAILABLE' })
      skuGaps.push({ code: 'SKU_SOURCE_UNAVAILABLE', detail: `Direct SKU evidence ${evidence.evidenceId} is not source-verifiable`, evidenceId: evidence.evidenceId })
      continue
    }
    if (evidence.extractionMethod === 'OCR_UNVERIFIED') {
      ocrExcludedSkuEvidence += 1
      exclusions.push({ evidenceId: evidence.evidenceId, reasonCode: 'SKU_OCR_UNVERIFIED' })
      skuGaps.push({ code: 'SKU_OCR_UNVERIFIED', detail: `Unverified OCR in ${evidence.evidenceId} cannot confirm a complete PN`, evidenceId: evidence.evidenceId })
      continue
    }

    const fields = factsForEvidence(evidence, sourceReady)
    const unavailableFieldFacts = evidence.fields.length - fields.length
    if (unavailableFieldFacts > 0) {
      skuGaps.push({ code: 'FIELD_SOURCE_UNAVAILABLE', detail: `${unavailableFieldFacts} field fact(s) in ${evidence.evidenceId} were excluded because their source binding is unavailable`, evidenceId: evidence.evidenceId })
    }
    const normalizedPartNumber = evidence.partNumber.toUpperCase()
    const group = directByPartNumber.get(normalizedPartNumber) ?? []
    group.push({ evidence, fields })
    directByPartNumber.set(normalizedPartNumber, group)
  }

  const conflicts: SeriesImportReport['confirmedSkuEvidence']['conflicts'] = []
  const confirmedRecords: ConfirmedSkuRecord[] = []
  for (const normalizedPartNumber of [...directByPartNumber.keys()].sort(compareText)) {
    const group = directByPartNumber.get(normalizedPartNumber) ?? []
    const fieldFacts = new Map<string, FieldEvidence[]>()
    for (const item of group) {
      for (const fact of item.fields) {
        const facts = fieldFacts.get(fact.field) ?? []
        facts.push(fact)
        fieldFacts.set(fact.field, facts)
      }
    }
    const conflictingFields = [...fieldFacts.entries()]
      .filter(([, facts]) => new Set(facts.map(comparableFactKey)).size > 1)
      .map(([field]) => field)
      .sort(compareText)
    const evidenceIds = group.map((item) => item.evidence.evidenceId).sort(compareText)
    if (conflictingFields.length > 0) {
      conflicts.push({ normalizedPartNumber, evidenceIds, fields: conflictingFields })
      skuGaps.push({ code: 'SKU_FIELD_CONFLICT', detail: `${normalizedPartNumber} has conflicting field facts and is excluded as a whole record`, evidenceId: evidenceIds.join(',') })
      continue
    }
    const fields: ConfirmedSkuRecord['fields'] = [...fieldFacts.entries()]
      .sort(([left], [right]) => compareText(left, right))
      .map(([field, facts]) => ({
        field,
        facts: facts.sort((left, right) => compareText(`${left.sourceRef.sourceId}:${left.sourceRef.locator}:${left.rawValue}`, `${right.sourceRef.sourceId}:${right.sourceRef.locator}:${right.rawValue}`))
      }))
    confirmedRecords.push({
      normalizedPartNumber,
      observedPartNumbers: [...new Set(group.map((item) => item.evidence.partNumber))].sort(compareText),
      evidenceIds,
      kinds: [...new Set(group.map((item) => item.evidence.kind))].sort(compareText),
      fields
    })
  }

  let coverage: 'OBSERVED_SUBSET' | 'SOURCE_COMPLETE' = 'OBSERVED_SUBSET'
  const coverageClaim = manifest.skuCoverageClaim
  const completenessBlockers: ImportGap[] = []
  if (coverageClaim.kind === 'SOURCE_COMPLETE') {
    if (!sourceReady(coverageClaim.sourceRef) || !coverageClaim.extractionComplete || coverageClaim.statement.trim().length === 0) {
      completenessBlockers.push({
        code: 'SOURCE_COMPLETENESS_UNPROVEN',
        detail: 'SOURCE_COMPLETE requires a valid source locator, a non-empty statement and extractionComplete=true'
      })
    }
    if (coverageClaim.completeSkuScopeStatement.trim().length === 0) {
      completenessBlockers.push({
        code: 'SOURCE_COMPLETENESS_SCOPE_UNDECLARED',
        detail: 'SOURCE_COMPLETE requires an explicit complete-SKU scope statement; a locator plus prose is not a completeness proof'
      })
    }
    if (coverageClaim.declaredSkuListLocator.trim().length === 0) {
      completenessBlockers.push({
        code: 'SOURCE_COMPLETENESS_SKU_LIST_UNBOUND',
        detail: 'SOURCE_COMPLETE must be bound to a concrete SKU list or table locator inside the cited source'
      })
    }
    if (coverageClaim.extractionBlockers.length > 0) {
      completenessBlockers.push({
        code: 'SOURCE_COMPLETENESS_EXTRACTION_BLOCKED',
        detail: `declared extraction blockers prevent completeness: ${coverageClaim.extractionBlockers.join('; ')}`
      })
    }
    if (ocrExcludedSkuEvidence > 0) {
      completenessBlockers.push({
        code: 'SOURCE_COMPLETENESS_OCR_EXCLUDED',
        detail: `${ocrExcludedSkuEvidence} direct SKU evidence item(s) were excluded as OCR_UNVERIFIED; completeness cannot rest on unverified OCR`
      })
    }
    if (confirmedRecords.length === 0) {
      completenessBlockers.push({
        code: 'SOURCE_COMPLETENESS_NO_CONFIRMED_SKU',
        detail: 'no direct SKU evidence survived verification; an empty confirmed set is never a complete SKU set'
      })
    }
    if (completenessBlockers.length === 0) {
      coverage = 'SOURCE_COMPLETE'
    } else {
      skuGaps.push(...completenessBlockers)
    }
  } else {
    skuGaps.push({ code: 'SKU_COVERAGE_OBSERVED_SUBSET', detail: 'The imported PN set is an evidence-backed subset, not a claim of series completeness' })
  }
  if (confirmedRecords.length === 0) {
    skuGaps.push({ code: 'NO_DIRECT_CONFIRMED_SKU_EVIDENCE', detail: 'No source-verifiable direct complete-PN evidence is available; no SKU was synthesized from grammar' })
  }

  const corpusCases: SeriesImportReport['corpusCases'] = [
    ...confirmedRecords.map((record) => ({
      caseId: record.evidenceIds[0] ?? record.normalizedPartNumber,
      kind: 'CONFIRMED_EXACT_PN' as const,
      rawValue: record.observedPartNumbers[0] ?? record.normalizedPartNumber,
      membership: 'CONFIRMED' as const,
      evidenceIds: record.evidenceIds
    })),
    ...namingCorpusCases
  ].sort((left, right) => compareText(`${left.kind}:${left.caseId}`, `${right.kind}:${right.caseId}`))

  topGaps.push(...grammarGaps, ...parserGaps, ...skuGaps)
  const allGaps = uniqueGaps(topGaps)
  const sourceAvailable = sourceMetadata.some((source) => source.status === 'READY')
  const hasConflicts = conflicts.length > 0
  const topStatus: ImportStatus = !sourceAvailable
    ? 'BLOCKED'
    : allGaps.length > 0 || hasConflicts || coverage !== 'SOURCE_COMPLETE'
      ? 'PARTIAL'
      : 'READY'
  const skuStatus: ImportStatus = !sourceAvailable
    ? 'BLOCKED'
    : coverage === 'SOURCE_COMPLETE' && conflicts.length === 0 && skuGaps.length === 0
      ? 'READY'
      : 'PARTIAL'
  const codingRuleStatus: ImportStatus = sourceAvailable
    ? validGrammarEvidence.length > 0 && grammarGaps.length === 0
      ? 'READY'
      : 'PARTIAL'
    : 'BLOCKED'
  const normalizedGrammar = normalizedManifest.grammarEvidence.filter((evidence) =>
    sourceReady(evidence.sourceRef) && evidence.extractionMethod !== 'OCR_UNVERIFIED'
  )
  const catalogProposal = { status: 'DEFERRED' as const, entries: [] }
  const acquisitionRequests: SeriesImportReport['importResult']['acquisitionRequests'] = []
  if (coverage !== 'SOURCE_COMPLETE') {
    acquisitionRequests.push({
      seriesKey: manifest.seriesKey,
      reason: confirmedRecords.length > 0 ? 'SKU_SET_IS_OBSERVED_SUBSET' : 'NO_DIRECT_CONFIRMED_SKU_EVIDENCE',
      requiredEvidence: ['official source explicitly defining SKU-list scope', 'complete source-backed full part numbers and field rows']
    })
  }
  if (completenessBlockers.length > 0) {
    acquisitionRequests.push({
      seriesKey: manifest.seriesKey,
      reason: 'SOURCE_COMPLETENESS_BLOCKED',
      requiredEvidence: completenessBlockers.map((gap) => `${gap.code}: ${gap.detail}`).sort(compareText)
    })
  }
  if (conflicts.length > 0) {
    acquisitionRequests.push({
      seriesKey: manifest.seriesKey,
      reason: 'CONFLICTING_FIELD_EVIDENCE',
      requiredEvidence: conflicts.flatMap((conflict) => conflict.fields.map((field) => `${conflict.normalizedPartNumber}:${field}`)).sort(compareText)
    })
  }

  const report: SeriesImportReport = {
    reportVersion: 1,
    manifestFingerprint,
    seriesKey: manifest.seriesKey,
    status: topStatus,
    normalizedSourceMetadata: {
      manufacturer: manifest.manufacturer,
      category: manifest.category,
      series: manifest.series,
      scope: manifest.scope,
      sources: sourceMetadata
    },
    parserCoverage: {
      status: parserStatus,
      mode: manifest.parserBinding.mode,
      adapterPath: adapterPath ?? (normalizedRelativePath(manifest.parserBinding.adapterPath) ?? manifest.parserBinding.adapterPath.replace(/\\/g, '/')),
      grammarEvidenceIds: [...manifest.parserBinding.grammarEvidenceIds].sort(compareText),
      gaps: uniqueGaps(parserGaps)
    },
    codingRuleEvidence: {
      status: codingRuleStatus,
      records: normalizedGrammar,
      gaps: uniqueGaps(grammarGaps)
    },
    confirmedSkuEvidence: {
      status: skuStatus,
      coverage,
      records: confirmedRecords,
      exclusions: exclusions.sort((left, right) => compareText(`${left.evidenceId}:${left.reasonCode}`, `${right.evidenceId}:${right.reasonCode}`)),
      conflicts: conflicts.sort((left, right) => compareText(left.normalizedPartNumber, right.normalizedPartNumber)),
      gaps: uniqueGaps(skuGaps)
    },
    corpusCases,
    catalogProposal,
    importResult: {
      status: topStatus,
      confirmedPartNumbers: confirmedRecords.map((record) => record.normalizedPartNumber),
      conflicts: conflicts.sort((left, right) => compareText(left.normalizedPartNumber, right.normalizedPartNumber)),
      gaps: allGaps,
      acquisitionRequests
    }
  }

  return { normalizedManifest, report }
}

/** CLI 层读取 JSON 时使用，避免把文件路径错误伪装成空来源。 */
export function readManifestFile(manifestPath: string): unknown {
  if (!existsSync(manifestPath)) throw new SeriesImportInputError(`manifest file does not exist: ${manifestPath}`)
  const contents = readFileSync(manifestPath, 'utf8')
  try {
    return JSON.parse(contents) as unknown
  } catch (error) {
    throw new SeriesImportInputError(`manifest is not valid JSON: ${String(error)}`)
  }
}
