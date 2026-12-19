import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assertPrivateGovernanceInventory } from '../../../tools/part-number-series-import/evidence-paths'

const indexPath = 'tools/part-number-governance/artifact-index.json'
let scratch: string
let checkout: string
let archive: string

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'derate-governance-boundary-'))
  checkout = path.join(scratch, 'checkout')
  archive = path.join(scratch, 'archive')
  mkdirSync(checkout)
  mkdirSync(archive)
})
afterEach(() => rmSync(scratch, { recursive: true, force: true }))

function writePlaceholder(root: string) {
  const file = path.join(root, indexPath)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, '{"tag":"invented","files":[]}')
}

describe('historical governance boundary without private bytes', () => {
  it('does not consult the checkout when the external archive is not configured', () => {
    writePlaceholder(checkout)
    expect(() => assertPrivateGovernanceInventory({}, checkout)).toThrow(/set DERATE_EVIDENCE_DIR/)
  })

  it('names the absent original index without falling back', () => {
    writePlaceholder(checkout)
    expect(() => assertPrivateGovernanceInventory({ DERATE_EVIDENCE_DIR: archive }, checkout))
      .toThrow(/missing or unreadable.*artifact-index\.json/)
  })

  it('rejects a substitute index before parsing it', () => {
    writePlaceholder(archive)
    expect(() => assertPrivateGovernanceInventory({ DERATE_EVIDENCE_DIR: archive }, checkout))
      .toThrow(/SHA-256 mismatch.*artifact-index\.json/)
  })

  it('keeps original signed artifacts and frozen decisions outside the checkout', () => {
    for (const relative of [
      indexPath,
      'docs/maintenance/PART_NUMBER_DATA_AUTHORITY_DECISIONS.md',
      'docs/maintenance/PART_NUMBER_APPROVER_IDENTITY_PROVENANCE.md'
    ]) {
      expect(existsSync(relative), relative).toBe(false)
    }
  })
})
