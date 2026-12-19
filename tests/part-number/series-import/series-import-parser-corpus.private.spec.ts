import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SERIES_ADAPTERS } from '../../../tools/part-number-series-import/adapters'
import type { SeriesAdapter } from '../../../tools/part-number-series-import/adapters/types'
import { readReplayFile } from '../../../tools/part-number-series-import/evidence-paths'
import { prepareSeriesImport } from '../../../tools/part-number-series-import/prepare'
import type { DirectSkuEvidence, SeriesImportManifest } from '../../../tools/part-number-series-import/types'

const frontendRoot = path.resolve(__dirname, '../../..')
const manifestDirectory = 'docs/maintenance/evidence/part-number/series-import'

function loadManifest(manifest: string): SeriesImportManifest {
  return JSON.parse(readReplayFile(manifestDirectory + '/' + manifest, process.env, frontendRoot).toString('utf8')) as SeriesImportManifest
}

/** 只取直接完整 PN 证据；`NAMING_EXAMPLE` 不是 SKU membership 证据。 */
function directEvidence(manifest: SeriesImportManifest): DirectSkuEvidence[] {
  return manifest.skuEvidence.filter((item): item is DirectSkuEvidence => item.kind !== 'NAMING_EXAMPLE')
}

/** 由 grammar 各段 observedCodes 做笛卡尔积（只取纯字母数字码，避免生成含空格/括号的非法串） */
function cartesianPartNumbers(adapter: SeriesAdapter): string[] {
  const prefixCodes = adapter.grammar.find((segment) => segment.position === 1)?.observedCodes ?? []
  const rest = adapter.grammar
    .filter((segment) => segment.position > 1)
    .map((segment) => segment.observedCodes.filter((code) => /^[A-Za-z0-9]+$/.test(code)))
  let combos: string[] = [...prefixCodes]
  for (const codes of rest) {
    const next: string[] = []
    for (const combo of combos) for (const code of codes) next.push(`${combo}${code}`)
    combos = next
  }
  return combos
}

describe('Source-backed parser membership replay', () => {
  it('confirmedPartNumbers 已排序去重，且与 manifest 直接证据集合逐条一致', () => {
    for (const adapter of SERIES_ADAPTERS) {
      const sorted = [...adapter.confirmedPartNumbers]
      expect(sorted, adapter.seriesKey).toEqual([...sorted].sort())
      expect(new Set(sorted).size, adapter.seriesKey).toBe(sorted.length)

      const manifest = loadManifest(adapter.positiveCases[0]?.evidence.manifest ?? '')
      const evidenced = directEvidence(manifest).map((item) => item.partNumber.toUpperCase()).sort()
      expect([...adapter.confirmedPartNumbers].sort(), adapter.seriesKey).toEqual(evidenced)
    }
  })

  it('confirmed set 与 import result 一致（membership 留在导入输出层，不由 parser 产生）', () => {
    for (const adapter of SERIES_ADAPTERS) {
      const manifest = loadManifest(adapter.positiveCases[0]?.evidence.manifest ?? '')
      const prepared = prepareSeriesImport(manifest, frontendRoot)
      expect(prepared.report.importResult.confirmedPartNumbers, adapter.seriesKey).toEqual(
        [...adapter.confirmedPartNumbers].sort()
      )
    }
  })

  it('笛卡尔积产生的 PN 中，只有已确认集合出现在 manifest 直接证据里', () => {
    for (const adapter of SERIES_ADAPTERS) {
      const manifest = loadManifest(adapter.positiveCases[0]?.evidence.manifest ?? '')
      const evidenceSet = new Set(directEvidence(manifest).map((item) => item.partNumber.toUpperCase()))
      const confirmed = new Set(adapter.confirmedPartNumbers)
      const generated = cartesianPartNumbers(adapter)

      for (const partNumber of generated) {
        const upper = partNumber.toUpperCase()
        if (confirmed.has(upper)) {
          expect(evidenceSet.has(upper), `${upper} 已确认却无直接证据`).toBe(true)
        } else {
          expect(evidenceSet.has(upper), `${adapter.seriesKey}: ${upper} 由码表拼出，不得成为证据条目`).toBe(false)
        }
      }
    }
  })

  it('corroborates the public matrix cases against original direct evidence', () => {
    const adapter = SERIES_ADAPTERS.find(item => item.seriesKey === 'cctc-tcc')!
    const manifest = loadManifest(adapter.positiveCases[0]?.evidence.manifest ?? '')
    const directEvidenceSet = new Set(directEvidence(manifest).map(item => item.partNumber.toUpperCase()))
    expect(directEvidenceSet.has('TCC0805X5R105M500FT')).toBe(false)
    expect(directEvidenceSet.has('TCC0603X7R104K6R3CT')).toBe(false)
  })
})
