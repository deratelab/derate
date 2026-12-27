import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import type { SeriesImportReport } from '../../../tools/part-number-series-import/types'

it('prepares independently authored local source bytes through the real CLI without a private archive', () => {
  const root = path.resolve(__dirname, '../../..')
  const fixture = mkdtempSync(path.join(tmpdir(), 'synthetic-prepare-'))
  try {
    // The CLI resolves inputs relative to its own checkout. Preserve that boundary.
    const tools = 'tools/part-number-series-import'
    cpSync(path.join(root, tools), path.join(fixture, tools), { recursive: true })
    mkdirSync(path.join(fixture, 'tools/shared'), { recursive: true })
    cpSync(path.join(root, 'tools/shared/cli-bundle.cjs'), path.join(fixture, 'tools/shared/cli-bundle.cjs'))
    symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'junction')
    symlinkSync(path.join(root, 'src'), path.join(fixture, 'src'), 'junction')
    const cli = path.join(fixture, tools, 'cli', 'series-import.cjs')
    const sourceFile = path.join(fixture, 'invented-source.txt')
    const manifestFile = path.join(fixture, 'source-manifest.json')
    const bytes = 'Authored test document, not a manufacturer extract.\nFICTIONAL-PREPARE-370 | resistance=370 ohm\n'
    const sourceRef = { sourceId: 'authored-synthetic', locator: 'invented row 2' }
    writeFileSync(sourceFile, bytes)
    writeFileSync(manifestFile, JSON.stringify({
      schemaVersion: 1,
      seriesKey: 'synthetic-prepare',
      manufacturer: 'Invented Test Vendor',
      category: 'resistor',
      series: 'Fictional Test Series',
      scope: 'One authored fixture row',
      skuCoverageClaim: { kind: 'OBSERVED_SUBSET' },
      sources: [{
        sourceId: sourceRef.sourceId,
        path: path.relative(fixture, sourceFile).split(path.sep).join('/'),
        sha256: createHash('sha256').update(bytes).digest('hex').toUpperCase(),
        title: 'Authored synthetic evidence used only for tests',
        revision: null,
        scope: 'Fictional record only',
        origin: 'USER_PROVIDED_OFFICIAL'
      }],
      parserBinding: {
        mode: 'EXACT_ONLY',
        adapterPath: 'tools/part-number-series-import/prepare.ts',
        grammarEvidenceIds: []
      },
      grammarEvidence: [],
      skuEvidence: [{
        evidenceId: 'invented-sku-1',
        kind: 'PRODUCT_ROW',
        extractionMethod: 'MANUAL_TRANSCRIPTION',
        partNumber: 'FICTIONAL-PREPARE-370',
        partNumberRef: sourceRef,
        fields: [{ field: 'resistance', rawValue: '370 ohm', normalizedValue: '370', unit: 'ohm', sourceRef }]
      }]
    }))
    const env = { ...process.env }
    delete env.DERATE_EVIDENCE_DIR
    function prepare(out: string): { status: number | null; report: SeriesImportReport } {
      const directory = path.join(fixture, out)
      const result = spawnSync(process.execPath, [cli, 'prepare', '--manifest', manifestFile, '--out', directory], {
        cwd: fixture,
        encoding: 'utf8',
        env
      })
      expect(result.error).toBeUndefined()
      expect(result.stderr).toBe('')
      return {
        status: result.status,
        report: JSON.parse(readFileSync(path.join(directory, 'import-report.json'), 'utf8')) as SeriesImportReport
      }
    }
    const valid = prepare('valid')
    expect(valid.status).toBe(0)
    expect(valid.report.confirmedSkuEvidence.records).toMatchObject([{
      normalizedPartNumber: 'FICTIONAL-PREPARE-370',
      fields: [{ field: 'resistance', facts: [{ normalizedValue: '370', unit: 'ohm' }] }]
    }])
    writeFileSync(sourceFile, bytes + 'tampered after manifest freeze\n')
    const changed = prepare('changed')
    expect(changed.status).toBe(1)
    expect(changed.report.confirmedSkuEvidence.records).toEqual([])
    expect(changed.report.normalizedSourceMetadata.sources).toMatchObject([{ status: 'BLOCKED', reasonCode: 'SOURCE_HASH_MISMATCH' }])
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
