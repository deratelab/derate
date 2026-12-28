import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { replayRulePath } from '../support/workflow-replay'
import { readReplayFile, resolveReplayPath } from '../../../tools/part-number-series-import/evidence-paths'
import { prepareSeriesImport, SeriesImportInputError } from '../../../tools/part-number-series-import/prepare'
import type { SeriesImportManifest } from '../../../tools/part-number-series-import/types'

const frontendRoot = path.resolve(__dirname, '../../..')
const manifestDirectory = 'docs/maintenance/evidence/part-number/series-import'
const manifestRelative = `${manifestDirectory}/cctc-tcc.source-manifest.v1.json`
const cliPath = path.resolve(frontendRoot, 'tools/part-number-series-import/cli/series-import.cjs')
const temporaryDirectories: string[] = []

function fixture(): SeriesImportManifest {
  return loadManifest('cctc-tcc.source-manifest.v1.json')
}

function loadManifest(fileName: string): SeriesImportManifest {
  const bytes = readReplayFile(`${manifestDirectory}/${fileName}`, process.env, frontendRoot)
  const manifest = JSON.parse(bytes.toString('utf8')) as SeriesImportManifest
  manifest.parserBinding.adapterPath = replayRulePath(manifest.parserBinding.adapterPath)
  return manifest
}

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'part-number-series-import-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('Series Import source contract v1', () => {
  it('retains TCC grammar separately from two direct exact-PN evidence rows', () => {
    const prepared = prepareSeriesImport(fixture(), frontendRoot)

    expect(prepared.report.status).toBe('PARTIAL')
    expect(prepared.report.normalizedSourceMetadata.sources).toHaveLength(2)
    expect(prepared.report.normalizedSourceMetadata.sources.map((source) => source.sha256)).toEqual([
      expect.stringMatching(/^[A-F0-9]{64}$/),
      expect.stringMatching(/^[A-F0-9]{64}$/)
    ])
    expect(prepared.report.normalizedSourceMetadata.sources.map((source) => source.revision)).toEqual(['DRAAW108N/0', null])
    expect(prepared.report.codingRuleEvidence.records).toHaveLength(2)
    expect(prepared.report.codingRuleEvidence.records[0]).not.toHaveProperty('partNumber')
    expect(prepared.report.confirmedSkuEvidence.coverage).toBe('OBSERVED_SUBSET')
    expect(prepared.report.confirmedSkuEvidence.records.map((record) => record.normalizedPartNumber)).toEqual([
      'TCC0603X5R106M6R3CT',
      'TCC0603X7R104K500CT'
    ])
    expect(prepared.report.confirmedSkuEvidence.records[0].fields.map((field) => field.field)).toEqual([
      'capacitance',
      'dielectric',
      'size',
      'tolerance',
      'voltage'
    ])
    expect(prepared.report.parserCoverage.mode).toBe('EXACT_ONLY')
    expect(prepared.report.parserCoverage.adapterPath).toBe('src/domain/part-number/rules/mlcc/cctc-tcc.definitions.ts')
    expect(prepared.report.parserCoverage.status).toBe('PARTIAL')
    expect(prepared.report.catalogProposal).toEqual({ status: 'DEFERRED', entries: [] })
    expect(prepared.report.importResult.gaps.map((gap) => gap.code)).toContain('SKU_COVERAGE_OBSERVED_SUBSET')
    expect(prepared.report.corpusCases.filter((testCase) => testCase.membership === 'CONFIRMED')).toHaveLength(2)
    expect(prepared.report.corpusCases.find((testCase) => testCase.kind === 'GRAMMAR_NAMING_EXAMPLE')?.membership).toBe('UNCONFIRMED')
  })

  it('produces identical normalized manifest and report for identical input bytes', () => {
    const manifest = fixture()
    const first = prepareSeriesImport(manifest, frontendRoot)
    const second = prepareSeriesImport(manifest, frontendRoot)

    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
  })

  it('does not create SKUs from code tables or their naming example', () => {
    const manifest = fixture()
    manifest.skuEvidence = []
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.records).toEqual([])
    expect(prepared.report.importResult.confirmedPartNumbers).toEqual([])
    expect(prepared.report.importResult.gaps.map((gap) => gap.code)).toContain('NO_DIRECT_CONFIRMED_SKU_EVIDENCE')
    expect(prepared.report.corpusCases.some((testCase) => testCase.rawValue.includes('TCC0805'))).toBe(false)
    expect(prepared.report.catalogProposal.entries).toEqual([])
  })

  it('keeps a naming-only full-looking string unconfirmed and never normalizes it into an SKU', () => {
    const manifest = fixture()
    manifest.skuEvidence = [
      {
        evidenceId: 'naming-example-only',
        kind: 'NAMING_EXAMPLE',
        extractionMethod: 'PDF_TEXT',
        rawText: 'TCC0805X7R104K500CT',
        sourceRef: {
          sourceId: 'cctc-approval-sheet',
          locator: '物理页 7，代码示例；没有完整 SKU 行'
        }
      }
    ]
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.records).toEqual([])
    expect(prepared.report.confirmedSkuEvidence.exclusions).toContainEqual({
      evidenceId: 'naming-example-only',
      reasonCode: 'NAMING_EXAMPLE_NOT_SKU_MEMBERSHIP_EVIDENCE'
    })
    expect(prepared.report.importResult.confirmedPartNumbers).not.toContain('TCC0805X7R104K500CT')
  })

  it('excludes a whole PN record when direct evidence contains conflicting field facts', () => {
    const manifest = fixture()
    const original = manifest.skuEvidence.find((item) => item.kind !== 'NAMING_EXAMPLE')
    expect(original).toBeDefined()
    if (!original || original.kind === 'NAMING_EXAMPLE') throw new Error('fixture must contain direct SKU evidence')
    const conflicting = structuredClone(original)
    conflicting.evidenceId = 'conflicting-voltage-evidence'
    const voltage = conflicting.fields.find((field) => field.field === 'voltage')
    expect(voltage).toBeDefined()
    if (!voltage) throw new Error('fixture must contain voltage field evidence')
    voltage.normalizedValue = '48'
    manifest.skuEvidence.push(conflicting)

    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.conflicts).toEqual([
      expect.objectContaining({
        normalizedPartNumber: 'TCC0603X7R104K500CT',
        fields: ['voltage']
      })
    ])
    expect(prepared.report.confirmedSkuEvidence.records.map((record) => record.normalizedPartNumber)).toEqual([
      'TCC0603X5R106M6R3CT'
    ])
  })

  it('blocks source-dependent facts when the declared source hash drifts', () => {
    const manifest = fixture()
    manifest.sources[0].sha256 = '0'.repeat(64)
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.normalizedSourceMetadata.sources.find((source) => source.sourceId === 'cctc-approval-sheet')).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'SOURCE_HASH_MISMATCH'
    })
    expect(prepared.report.confirmedSkuEvidence.records).toEqual([])
    expect(prepared.report.importResult.gaps.map((gap) => gap.code)).toContain('SOURCE_HASH_MISMATCH')
  })

  it('does not accept a SOURCE_COMPLETE claim without a complete extraction and bound locator', () => {
    const manifest = fixture()
    manifest.skuCoverageClaim = {
      kind: 'SOURCE_COMPLETE',
      sourceRef: { sourceId: 'cctc-approval-sheet', locator: 'complete table claim' },
      statement: 'The source lists every exact PN in the series.',
      completeSkuScopeStatement: '承认书 7.x 全部产品行',
      declaredSkuListLocator: '物理页 48/56 表格',
      extractionComplete: false,
      extractionBlockers: []
    }
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.coverage).toBe('OBSERVED_SUBSET')
    expect(prepared.report.confirmedSkuEvidence.gaps.map((gap) => gap.code)).toContain('SOURCE_COMPLETENESS_UNPROVEN')
  })

  it('accepts SOURCE_COMPLETE only when scope, SKU list locator and extraction are all bound', () => {
    const manifest = fixture()
    manifest.skuCoverageClaim = {
      kind: 'SOURCE_COMPLETE',
      sourceRef: { sourceId: 'cctc-approval-sheet', locator: '物理页 48/56，承认书适用范围与完整提取声明' },
      statement: 'The cited source scope was fully reviewed and every exact PN instance in that declared scope was transcribed.',
      completeSkuScopeStatement: '承认书 DRAAW108N/0 中逐字出现的全部完整 PN 实例',
      declaredSkuListLocator: '物理页 48 Reel Label 与物理页 56 特性曲线标题',
      extractionComplete: true,
      extractionBlockers: []
    }
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.coverage).toBe('SOURCE_COMPLETE')
    expect(prepared.report.confirmedSkuEvidence.status).toBe('READY')
  })

  it('rejects evidence structures that place an SKU inside grammar evidence', () => {
    const invalid = JSON.parse(JSON.stringify(fixture())) as Record<string, unknown>
    const grammar = invalid.grammarEvidence as Array<Record<string, unknown>>
    grammar[0].partNumber = 'TCC0805X7R104K500CT'

    expect(() => prepareSeriesImport(invalid, frontendRoot)).toThrow(SeriesImportInputError)
  })

  it('replays TCC / SKFB / GR through the same source contract', () => {
    const keys = [
      { key: 'cctc-tcc', file: 'cctc-tcc.source-manifest.v1.json' },
      { key: 'scientic-skfb', file: 'scientic-skfb.source-manifest.v1.json' },
      { key: 'giantohm-gr', file: 'giantohm-gr.source-manifest.v1.json' }
    ]
    const prepared = keys.map((entry) => {
      const manifest = loadManifest(entry.file)
      const first = prepareSeriesImport(manifest, frontendRoot)
      const second = prepareSeriesImport(loadManifest(entry.file), frontendRoot)
      return { key: entry.key, report: first.report, deterministic: JSON.stringify(second) === JSON.stringify(first) }
    })

    for (const entry of prepared) {
      const report = entry.report
      expect(report.seriesKey, entry.key).toBe(entry.key)
      expect(report.parserCoverage.status, entry.key).toBe('PARTIAL')
      expect(entry.deterministic, `${entry.key} 同输入必须同输出`).toBe(true)
      expect(report.normalizedSourceMetadata.sources.length, entry.key).toBeGreaterThan(0)
      for (const source of report.normalizedSourceMetadata.sources) {
        const label = `${entry.key}/${source.sourceId}`
        expect(source.sha256, label).toMatch(/^[A-F0-9]{64}$/)
        expect(source.expectedSha256, label).toMatch(/^[A-F0-9]{64}$/)
        expect(source.status, label).toBe('READY')
      }
      for (const testCase of report.corpusCases) {
        if (testCase.kind === 'GRAMMAR_NAMING_EXAMPLE') {
          expect(testCase.membership, `${entry.key} 命名示例不得成为 CONFIRMED`).toBe('UNCONFIRMED')
        }
      }
      expect(report.corpusCases.filter((testCase) => testCase.membership === 'CONFIRMED').length, entry.key).toBe(
        report.confirmedSkuEvidence.records.length
      )
      expect(report.catalogProposal, entry.key).toEqual({ status: 'DEFERRED', entries: [] })
      expect(report.confirmedSkuEvidence.coverage, entry.key).toBe('OBSERVED_SUBSET')
      expect(report.status, entry.key).toBe('PARTIAL')
    }

    const find = (key: string) => {
      const entry = prepared.find((item) => item.key === key)
      if (!entry) throw new Error(`missing prepared entry ${key}`)
      return entry.report
    }
    expect(find('cctc-tcc').importResult.confirmedPartNumbers).toEqual([
      'TCC0603X5R106M6R3CT',
      'TCC0603X7R104K500CT'
    ])
    expect(find('scientic-skfb').importResult.confirmedPartNumbers).toEqual([
      'SKFB160808PB2R2M',
      'SKFB201210PL1R0MH01',
      'SKFB252010PL2R2M',
      'SKFB322512-2R2M'
    ])
    expect(find('giantohm-gr').importResult.confirmedPartNumbers).toEqual([])
    expect(find('giantohm-gr').importResult.gaps.map((gap) => gap.code)).toContain('NO_DIRECT_CONFIRMED_SKU_EVIDENCE')
    expect(find('giantohm-gr').importResult.acquisitionRequests.map((request) => request.reason)).toContain(
      'NO_DIRECT_CONFIRMED_SKU_EVIDENCE'
    )
  })

  it('blocks a readable source that declares no hash', () => {
    const manifest = fixture()
    delete manifest.sources[0].sha256
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.normalizedSourceMetadata.sources.find((source) => source.sourceId === 'cctc-approval-sheet')).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'SOURCE_HASH_UNDECLARED'
    })
    expect(prepared.report.confirmedSkuEvidence.records).toEqual([])
    expect(prepared.report.importResult.gaps.map((gap) => gap.code)).toContain('SOURCE_HASH_UNDECLARED')
  })

  it('stops confirming evidence once the actual source bytes drift', () => {
    const directory = temporaryDirectory()
    const sourceFile = path.join(directory, 'drifted-source.txt')
    const originalBytes = 'official source bytes v1\n'
    writeFileSync(sourceFile, originalBytes, 'utf8')
    const declaredHash = createHash('sha256').update(originalBytes).digest('hex').toUpperCase()

    const manifest = fixture()
    manifest.sources = [
      {
        sourceId: 'drifted-source',
        path: path.basename(sourceFile),
        sha256: declaredHash,
        title: '漂移样本',
        revision: null,
        scope: '仅用于验证实际字节漂移后 evidence 不可继续确认',
        origin: 'USER_PROVIDED_OFFICIAL'
      }
    ]
    manifest.grammarEvidence = []
    const direct = manifest.skuEvidence.find((item) => item.kind !== 'NAMING_EXAMPLE')
    if (!direct || direct.kind === 'NAMING_EXAMPLE') throw new Error('fixture must contain direct SKU evidence')
    const rebound = structuredClone(direct)
    rebound.partNumberRef = { sourceId: 'drifted-source', locator: '第 1 行' }
    rebound.fields = rebound.fields.map((fact) => ({ ...fact, sourceRef: { sourceId: 'drifted-source', locator: '第 1 行' } }))
    manifest.skuEvidence = [rebound]

    manifest.parserBinding.adapterPath = 'adapter.ts'
    writeFileSync(path.join(directory, 'adapter.ts'), 'export {}')
    const before = prepareSeriesImport(manifest, directory)
    expect(before.report.normalizedSourceMetadata.sources[0].status).toBe('READY')
    expect(before.report.confirmedSkuEvidence.records).toHaveLength(1)

    writeFileSync(sourceFile, `${originalBytes}ALTERED\n`, 'utf8')
    const after = prepareSeriesImport(manifest, directory)

    expect(after.report.normalizedSourceMetadata.sources[0]).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'SOURCE_HASH_MISMATCH'
    })
    expect(after.report.confirmedSkuEvidence.records).toEqual([])
    expect(after.report.importResult.confirmedPartNumbers).toEqual([])
  })

  it('rejects SOURCE_COMPLETE that only binds a locator and prose', () => {
    const manifest = fixture()
    manifest.skuCoverageClaim = {
      kind: 'SOURCE_COMPLETE',
      sourceRef: { sourceId: 'cctc-approval-sheet', locator: '物理页 48/56' },
      statement: 'The source lists every exact PN in the series.',
      completeSkuScopeStatement: '',
      declaredSkuListLocator: '',
      extractionComplete: true,
      extractionBlockers: []
    }
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.coverage).toBe('OBSERVED_SUBSET')
    expect(prepared.report.confirmedSkuEvidence.gaps.map((gap) => gap.code)).toEqual(
      expect.arrayContaining(['SOURCE_COMPLETENESS_SCOPE_UNDECLARED', 'SOURCE_COMPLETENESS_SKU_LIST_UNBOUND'])
    )
    expect(prepared.report.importResult.acquisitionRequests.map((request) => request.reason)).toContain(
      'SOURCE_COMPLETENESS_BLOCKED'
    )
  })

  it('downgrades SOURCE_COMPLETE when extraction blockers such as a missing page are declared', () => {
    const manifest = fixture()
    manifest.skuCoverageClaim = {
      kind: 'SOURCE_COMPLETE',
      sourceRef: { sourceId: 'cctc-approval-sheet', locator: '物理页 48/56' },
      statement: 'The source lists every exact PN in the series.',
      completeSkuScopeStatement: '承认书 DRAAW108N/0 中逐字出现的全部完整 PN 实例',
      declaredSkuListLocator: '物理页 48 Reel Label 与物理页 56 特性曲线标题',
      extractionComplete: true,
      extractionBlockers: ['物理页 12 缺页，未取得扫描件']
    }
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.coverage).toBe('OBSERVED_SUBSET')
    expect(prepared.report.confirmedSkuEvidence.status).toBe('PARTIAL')
    expect(prepared.report.confirmedSkuEvidence.gaps.map((gap) => gap.code)).toContain('SOURCE_COMPLETENESS_EXTRACTION_BLOCKED')
  })

  it('never reports SOURCE_COMPLETE when every SKU was excluded as unverified OCR', () => {
    const manifest = fixture()
    manifest.skuEvidence = manifest.skuEvidence
      .filter((item) => item.kind !== 'NAMING_EXAMPLE')
      .map((item, index) => ({ ...item, evidenceId: `ocr-sku-${index + 1}`, extractionMethod: 'OCR_UNVERIFIED' as const }))
    manifest.skuCoverageClaim = {
      kind: 'SOURCE_COMPLETE',
      sourceRef: { sourceId: 'cctc-approval-sheet', locator: '物理页 48/56' },
      statement: 'The source lists every exact PN in the series.',
      completeSkuScopeStatement: '承认书 DRAAW108N/0 中逐字出现的全部完整 PN 实例',
      declaredSkuListLocator: '物理页 48 Reel Label 与物理页 56 特性曲线标题',
      extractionComplete: true,
      extractionBlockers: []
    }
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.records).toEqual([])
    expect(prepared.report.confirmedSkuEvidence.coverage).toBe('OBSERVED_SUBSET')
    expect(prepared.report.confirmedSkuEvidence.gaps.map((gap) => gap.code)).toEqual(
      expect.arrayContaining(['SOURCE_COMPLETENESS_OCR_EXCLUDED', 'SOURCE_COMPLETENESS_NO_CONFIRMED_SKU'])
    )
  })

  it('treats the same numeric value with different units as a field conflict', () => {
    const manifest = fixture()
    const original = manifest.skuEvidence.find((item) => item.kind !== 'NAMING_EXAMPLE')
    if (!original || original.kind === 'NAMING_EXAMPLE') throw new Error('fixture must contain direct SKU evidence')
    const conflicting = structuredClone(original)
    conflicting.evidenceId = 'unit-conflict-evidence'
    const voltage = conflicting.fields.find((field) => field.field === 'voltage')
    if (!voltage) throw new Error('fixture must contain voltage field evidence')
    voltage.normalizedValue = '50'
    voltage.unit = 'mV'
    manifest.skuEvidence.push(conflicting)

    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.conflicts).toEqual([
      expect.objectContaining({ normalizedPartNumber: 'TCC0603X7R104K500CT', fields: ['voltage'] })
    ])
    expect(prepared.report.confirmedSkuEvidence.records.map((record) => record.normalizedPartNumber)).toEqual([
      'TCC0603X5R106M6R3CT'
    ])
  })

  it('keeps OCR_UNVERIFIED grammar out of the effective grammar evidence', () => {
    const manifest = fixture()
    manifest.grammarEvidence = [
      {
        evidenceId: 'ocr-grammar',
        sourceRef: { sourceId: 'cctc-approval-sheet', locator: '物理页 7，未核对 OCR 转录' },
        extractionMethod: 'OCR_UNVERIFIED',
        applicability: '未核对 OCR 只能作为 observation。',
        segments: [{ position: 1, label: '陶瓷电容器代号', meaning: 'Code of Ceramic Capacitor', observedCodes: ['TCC'] }],
        constraints: [],
        namingExamples: []
      }
    ]
    manifest.parserBinding = {
      mode: 'SOURCE_GRAMMAR',
      adapterPath: 'src/domain/part-number/rules/mlcc/cctc-tcc.definitions.ts',
      grammarEvidenceIds: ['ocr-grammar']
    }
    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.codingRuleEvidence.records).toEqual([])
    expect(prepared.report.codingRuleEvidence.gaps.map((gap) => gap.code)).toContain('GRAMMAR_OCR_UNVERIFIED')
    expect(prepared.report.parserCoverage.gaps.map((gap) => gap.code)).toContain('PARSER_GRAMMAR_BINDING_UNAVAILABLE')
  })

  it('keeps OCR_UNVERIFIED direct SKU evidence out of the confirmed SKU set', () => {
    const manifest = fixture()
    const original = manifest.skuEvidence.find((item) => item.kind !== 'NAMING_EXAMPLE')
    if (!original || original.kind === 'NAMING_EXAMPLE') throw new Error('fixture must contain direct SKU evidence')
    const ocr = structuredClone(original)
    ocr.evidenceId = 'ocr-direct-sku'
    ocr.extractionMethod = 'OCR_UNVERIFIED'
    ocr.partNumber = 'TCC0603X7R104K500CB'
    manifest.skuEvidence = [ocr]

    const prepared = prepareSeriesImport(manifest, frontendRoot)

    expect(prepared.report.confirmedSkuEvidence.records).toEqual([])
    expect(prepared.report.importResult.confirmedPartNumbers).toEqual([])
    expect(prepared.report.confirmedSkuEvidence.exclusions).toEqual([
      { evidenceId: 'ocr-direct-sku', reasonCode: 'SKU_OCR_UNVERIFIED' }
    ])
  })

  it('CLI writes stable machine-readable outputs without changing sources', () => {
    const firstDirectory = temporaryDirectory()
    const secondDirectory = temporaryDirectory()
    const args = [cliPath, 'prepare', '--manifest', resolveReplayPath(manifestRelative, process.env, frontendRoot)]
    execFileSync(process.execPath, [...args, '--out', firstDirectory], { cwd: frontendRoot, encoding: 'utf8' })
    execFileSync(process.execPath, [...args, '--out', secondDirectory], { cwd: frontendRoot, encoding: 'utf8' })

    const firstReport = readFileSync(path.join(firstDirectory, 'import-report.json'), 'utf8')
    const secondReport = readFileSync(path.join(secondDirectory, 'import-report.json'), 'utf8')
    expect(firstReport).toBe(secondReport)
    expect(readFileSync(path.join(firstDirectory, 'normalized-manifest.json'), 'utf8')).toBe(
      readFileSync(path.join(secondDirectory, 'normalized-manifest.json'), 'utf8')
    )
    const report = JSON.parse(firstReport)
    expect(report.status).toBe('PARTIAL')
    // The CLI must not silently redirect a missing adapter in an unmodified archive.
    expect(report.parserCoverage.status).toBe('BLOCKED')
    expect(report.parserCoverage.gaps).toContainEqual(expect.objectContaining({ code: 'PARSER_ADAPTER_UNAVAILABLE' }))
  })

  it('CLI replays every series manifest deterministically', () => {
    for (const fileName of [
      'cctc-tcc.source-manifest.v1.json',
      'scientic-skfb.source-manifest.v1.json',
      'giantohm-gr.source-manifest.v1.json',
      'samsung-cl.source-manifest.v1.json'
    ]) {
      const manifest = resolveReplayPath(`${manifestDirectory}/${fileName}`, process.env, frontendRoot)
      const firstDirectory = temporaryDirectory()
      const secondDirectory = temporaryDirectory()
      const args = [cliPath, 'prepare', '--manifest', manifest]
      execFileSync(process.execPath, [...args, '--out', firstDirectory], { cwd: frontendRoot, encoding: 'utf8' })
      execFileSync(process.execPath, [...args, '--out', secondDirectory], { cwd: frontendRoot, encoding: 'utf8' })

      const firstReport = readFileSync(path.join(firstDirectory, 'import-report.json'), 'utf8')
      expect(firstReport, fileName).toBe(readFileSync(path.join(secondDirectory, 'import-report.json'), 'utf8'))
      expect(readFileSync(path.join(firstDirectory, 'normalized-manifest.json'), 'utf8'), fileName).toBe(
        readFileSync(path.join(secondDirectory, 'normalized-manifest.json'), 'utf8')
      )
      expect(JSON.parse(firstReport).status, fileName).toBe('PARTIAL')
    }
  })
})
