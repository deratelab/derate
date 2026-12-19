import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { readEvidenceFile } from '../../tools/part-number-series-import/evidence-paths'

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const directory = 'catalog-fixtures/'

/**
 * Public private-evidence gate verifies archived legacy ZIP byte identity and archive signatures only.
 * Standalone field/link semantic replay for these archived partbench.lite/2.0 bundles lives in
 * DERATE_EVIDENCE_DIR/history/01d0a9a/catalog-replay/replay-lite-v2.cjs.
 */
describe('archived historical catalog ZIP bytes (private evidence)', () => {
  it('preserves exact byte length, ZIP signature and SHA-256 of gr-v2-20261215.zip', () => {
    const zip = readEvidenceFile(directory + 'gr-v2-20261215.zip')
    expect(zip).toHaveLength(1947)
    expect(zip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    expect(hash(zip)).toBe('0949b3cf3a9590db07d05c00e8f14111f9c96e88cb5197bd2eb460ed569704ac')
  })

  it('preserves exact byte length, ZIP signature and SHA-256 of verified-resistors.zip', () => {
    const zip = readEvidenceFile(directory + 'verified-resistors.zip')
    expect(zip).toHaveLength(2180)
    expect(zip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    expect(hash(zip)).toBe('256909dc4213244bb20bfdb613dcf6e2f5c6f9621af8e06739357c230a87b891')
  })
})
