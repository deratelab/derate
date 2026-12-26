import { describe, expect, it } from 'vitest'
import { performance } from 'node:perf_hooks'
import {
  DISCONTINUED_LIFECYCLE_STATUSES,
  classifyCatalogRecordFacts,
  isDiscontinuedLifecycleStatus,
  isVirtualReferenceOrigin,
  normalizeCatalogLifecycleStatus
} from '@/features/catalog-records/record-facts'
import { lifecycleAllowsAutoRecommendation } from '@/features/materials/part-number/catalog-authority'
import { catalogRecordView } from '../../../tools/mcp-server/catalog-tools'
import { bomTool } from '../../../tools/mcp-server/bom-tool'
import type { CatalogRecord } from '../../../tools/mcp-server/catalog-bridge'
import type { ToolContext } from '../../../tools/mcp-server/protocol'

const sha = 'b'.repeat(64)

function sampleRecord(overrides: {
  origin?: 'external' | 'embedded'
  usage?: 'reference' | 'selection'
  status?: 'verified' | 'draft' | 'tombstone'
  lifecycleStatus?: unknown
  evidenceNeedsRecheck?: boolean
}): CatalogRecord {
  const status = overrides.status ?? 'verified'
  return {
    partKey: 'giantohm:GR0603F10KT5G00',
    packageId: 'synthetic-pack',
    version: '1.0',
    archiveSha256: sha,
    origin: overrides.origin ?? 'external',
    usage: overrides.usage ?? 'selection',
    evidenceNeedsRecheck: overrides.evidenceNeedsRecheck ?? false,
    record: {
      mfr: 'giantohm',
      mpn: 'GR0603F10KT5G00',
      schemaKey: 'resistor',
      status,
      ...(overrides.lifecycleStatus !== undefined ? { lifecycleStatus: overrides.lifecycleStatus } : {}),
      ...(status === 'tombstone' ? {} : { packageCode: '0603', specs: { resistanceOhm: 10000 } })
    }
  }
}

describe('shared catalog record fact and risk classification', () => {
  it('normalizes lifecycle statuses and shares discontinued set with desktop auto-recommendation policy', () => {
    expect(DISCONTINUED_LIFECYCLE_STATUSES).toEqual(['nrnd', 'eol', 'obsolete'])
    for (const status of ['active', 'nrnd', 'eol', 'obsolete'] as const) {
      expect(normalizeCatalogLifecycleStatus(status)).toBe(status)
    }
    for (const raw of [undefined, null, '', 'unknown', 'ACTIVE', 42]) {
      expect(normalizeCatalogLifecycleStatus(raw)).toBe('unknown')
      expect(isDiscontinuedLifecycleStatus(raw)).toBe(false)
    }
    for (const status of ['active', 'unknown', 'nrnd', 'eol', 'obsolete'] as const) {
      expect(lifecycleAllowsAutoRecommendation({ catalogLifecycle: { status } })).toBe(
        !isDiscontinuedLifecycleStatus(status)
      )
    }
    expect(isVirtualReferenceOrigin('embedded')).toBe(true)
    expect(isVirtualReferenceOrigin('external')).toBe(false)
  })

  it('classifies all five standard risk codes identically across shared helper, catalog_query and bom_precheck while keeping MCP zero-trust', async () => {
    const cases: {
      name: string
      input: Parameters<typeof sampleRecord>[0]
      expectedLifecycle: string
      expectedVirtual: boolean
      expectedRisks: string[]
    }[] = [
      {
        name: 'clean external verified active record',
        input: { origin: 'external', usage: 'selection', status: 'verified', lifecycleStatus: 'active', evidenceNeedsRecheck: false },
        expectedLifecycle: 'active',
        expectedVirtual: false,
        expectedRisks: []
      },
      {
        name: 'tombstone external obsolete record',
        input: { origin: 'external', usage: 'selection', status: 'tombstone', lifecycleStatus: 'obsolete', evidenceNeedsRecheck: false },
        expectedLifecycle: 'obsolete',
        expectedVirtual: false,
        expectedRisks: ['tombstone', 'lifecycle-obsolete']
      },
      {
        name: 'draft embedded nrnd record needing recheck',
        input: { origin: 'embedded', usage: 'reference', status: 'draft', lifecycleStatus: 'nrnd', evidenceNeedsRecheck: true },
        expectedLifecycle: 'nrnd',
        expectedVirtual: true,
        expectedRisks: ['draft-only', 'virtual-reference-only', 'lifecycle-nrnd', 'evidence-needs-recheck']
      },
      {
        name: 'verified eol record with unknown-like omitted recheck',
        input: { origin: 'external', usage: 'reference', status: 'verified', lifecycleStatus: 'eol', evidenceNeedsRecheck: false },
        expectedLifecycle: 'eol',
        expectedVirtual: false,
        expectedRisks: ['lifecycle-eol']
      },
      {
        name: 'malformed lifecycle falls back to unknown without discontinued risk',
        input: { origin: 'embedded', usage: 'reference', status: 'verified', lifecycleStatus: 'invalid-status', evidenceNeedsRecheck: true },
        expectedLifecycle: 'unknown',
        expectedVirtual: true,
        expectedRisks: ['virtual-reference-only', 'evidence-needs-recheck']
      }
    ]

    const ctx: ToolContext = {
      modern: true,
      id: 1,
      deadline: performance.now() + 15000,
      signal: new AbortController().signal
    }

    for (const tc of cases) {
      const rec = sampleRecord(tc.input)
      const shared = classifyCatalogRecordFacts({
        origin: rec.origin,
        status: rec.record.status as 'verified' | 'draft' | 'tombstone',
        lifecycleStatus: rec.record.lifecycleStatus,
        evidenceNeedsRecheck: rec.evidenceNeedsRecheck
      })
      expect(shared.lifecycleStatus, tc.name).toBe(tc.expectedLifecycle)
      expect(shared.isVirtualReference, tc.name).toBe(tc.expectedVirtual)
      expect(shared.riskCodes, tc.name).toEqual(tc.expectedRisks)

      const view = catalogRecordView(rec, 7)
      expect(view.lifecycleStatus, tc.name).toBe(tc.expectedLifecycle)
      expect(view.isVirtualReference, tc.name).toBe(tc.expectedVirtual)
      expect(view.warnings, tc.name).toEqual(tc.expectedRisks)
      expect(view.canAutoSelectViaMcp, tc.name).toBe(false)
      expect(view.evidenceIncluded, tc.name).toBe(false)

      const bomOut = await bomTool(
        {
          rows: [
            {
              category: 'resistor',
              fields: [
                { name: 'manufacturer', value: 'giantohm' },
                { name: 'manufacturerPartNumber', value: 'GR0603F10KT5G00' }
              ]
            }
          ],
          includeLocalCatalogRisks: true,
          generation: 7
        },
        ctx,
        async (request) => {
          const requestedKeys = request.mode === 'lookup' ? request.partKeys : []
          const matched = requestedKeys.includes(rec.partKey) ? [rec] : []
          const missing = requestedKeys.filter((key) => key !== rec.partKey)
          return {
            generation: 7,
            pages: [],
            parts: matched,
            missingPartKeys: missing,
            checkedCount: requestedKeys.length,
            returnedCount: matched.length
          }
        }
      )
      const body = bomOut.structuredContent as Record<string, unknown>
      expect(body.grantsLocalTrust, tc.name).toBe(false)
      expect(body.automaticRecommendationAllowed, tc.name).toBe(false)
      const row0 = (body.rows as Record<string, unknown>[])[0]
      const bomRiskCodes = (row0.catalogRisks as { code: string }[]).map((r) => r.code)
      expect(bomRiskCodes, tc.name).toEqual(tc.expectedRisks)
      const match0 = (row0.catalogMatches as Record<string, unknown>[])[0]
      expect(match0.lifecycleStatus, tc.name).toBe(tc.expectedLifecycle)
      expect(match0.isVirtualReference, tc.name).toBe(tc.expectedVirtual)
      expect(match0.canAutoSelectViaMcp, tc.name).toBe(false)
      expect(match0.evidenceIncluded, tc.name).toBe(false)
    }
  })
})
