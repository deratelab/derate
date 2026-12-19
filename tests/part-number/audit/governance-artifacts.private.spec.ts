import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertPrivateGovernanceInventory } from '../../../tools/part-number-series-import/evidence-paths'

describe('historical signed governance artifacts', () => {
  it('preserves the complete original path, size and byte digest inventory', () => {
    const index = assertPrivateGovernanceInventory()
    expect(index.tag).toBe('archive/part-number-governance')
    expect(index.files).toHaveLength(11)
  })

  it('rejects a missing or tampered original even with a genuine index', () => {
    const { files: [first] } = assertPrivateGovernanceInventory()
    const scratch = mkdtempSync(path.join(tmpdir(), 'derate-governance-replay-'))
    try {
      const archive = process.env.DERATE_EVIDENCE_DIR as string
      const relative = 'tools/part-number-governance/artifact-index.json'
      const indexCopy = path.join(scratch, relative)
      mkdirSync(path.dirname(indexCopy), { recursive: true })
      copyFileSync(path.join(archive, relative), indexCopy)
      const env = { DERATE_EVIDENCE_DIR: scratch }
      expect(() => assertPrivateGovernanceInventory(env)).toThrow(/missing or unreadable.*\.approval\.json/)
      const tampered = path.join(scratch, first.path)
      mkdirSync(path.dirname(tampered), { recursive: true })
      writeFileSync(tampered, 'synthetic substitute')
      expect(() => assertPrivateGovernanceInventory(env)).toThrow(/SHA-256 mismatch.*\.approval\.json/)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
