import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertPrivateEvidenceInventory,
  assertPrivateReplayInventory,
  EXTERNAL_EVIDENCE_SHA256,
  EXTERNAL_REPLAY_SHA256,
  isExternalEvidence,
  isExternalReplayFile,
  readEvidenceFile,
  readReplayFile
} from '../../../tools/part-number-series-import/evidence-paths'

let scratch: string
let archive: string
let checkout: string
const first = Object.keys(EXTERNAL_EVIDENCE_SHA256)[0]
const firstReplay = Object.keys(EXTERNAL_REPLAY_SHA256)[0]

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'derate-evidence-boundary-'))
  archive = path.join(scratch, 'archive')
  checkout = path.join(scratch, 'checkout')
  mkdirSync(archive)
  mkdirSync(checkout)
})
afterEach(() => rmSync(scratch, { recursive: true, force: true }))

describe('private evidence boundary with no actual private bytes', () => {
  it('does not fall back to a checkout file without explicit configuration', () => {
    const placeholder = path.join(checkout, first)
    mkdirSync(path.dirname(placeholder), { recursive: true })
    writeFileSync(placeholder, 'synthetic placeholder, never production evidence')
    expect(() => readEvidenceFile(first, {}, checkout)).toThrow(/set DERATE_EVIDENCE_DIR/)
  })

  it('rejects unpinned input, traversal, absolute, UNC, drive-relative and in-checkout roots', () => {
    const env = { DERATE_EVIDENCE_DIR: archive }
    expect(isExternalEvidence(first)).toBe(true)
    if (process.platform === 'win32') {
      expect(isExternalEvidence(first.toUpperCase())).toBe(true)
      expect(() => readEvidenceFile(first.toUpperCase(), {}, checkout)).toThrow(/set DERATE_EVIDENCE_DIR/)
    }
    expect(() => readEvidenceFile('fixtures/synthetic.txt', env, checkout)).toThrow(/not in the frozen/)
    expect(() => readEvidenceFile('../' + first, env, checkout)).toThrow(/Invalid repository-relative/)
    expect(() => readEvidenceFile('/' + first, env, checkout)).toThrow(/Invalid repository-relative/)
    for (const input of ['relative', 'C:drive-relative', '\\\\host\\share']) {
      expect(() => readEvidenceFile(first, { DERATE_EVIDENCE_DIR: input }, checkout)).toThrow(/absolute local/)
    }
    expect(() => readEvidenceFile(first, { DERATE_EVIDENCE_DIR: checkout }, checkout)).toThrow(/separate from/)
    expect(() => readEvidenceFile(first, { DERATE_EVIDENCE_DIR: scratch }, checkout)).toThrow(/separate from/)
  })

  it('names absent evidence at preflight and refuses drift before consumption', () => {
    const env = { DERATE_EVIDENCE_DIR: archive }
    expect(() => assertPrivateEvidenceInventory(env, checkout)).toThrow(/missing or unreadable/)
    const supplied = path.join(archive, first)
    mkdirSync(path.dirname(supplied), { recursive: true })
    writeFileSync(supplied, 'invented evidence must never read as a pinned original')
    expect(() => readEvidenceFile(first, env, checkout)).toThrow(/SHA-256 mismatch/)
  })

  it('refuses a linked intermediate directory before following it', () => {
    const elsewhere = path.join(scratch, 'not-archive')
    mkdirSync(elsewhere)
    const link = path.join(archive, first.split('/')[0])
    symlinkSync(elsewhere, link, process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => readEvidenceFile(first, { DERATE_EVIDENCE_DIR: archive }, checkout)).toThrow(/may not traverse links/)
  })

  it('enforces the same fail-closed external boundary for pinned replay inventory', () => {
    expect(Object.keys(EXTERNAL_REPLAY_SHA256)).toHaveLength(27)
    expect(isExternalReplayFile(firstReplay)).toBe(true)
    const placeholder = path.join(checkout, firstReplay)
    mkdirSync(path.dirname(placeholder), { recursive: true })
    writeFileSync(placeholder, '{"placeholder":true}')
    expect(() => readReplayFile(firstReplay, {}, checkout)).toThrow(/set DERATE_EVIDENCE_DIR/)

    const env = { DERATE_EVIDENCE_DIR: archive }
    expect(() => readReplayFile('fixtures/unpinned-replay.json', env, checkout)).toThrow(/not in the frozen external replay/)
    expect(() => assertPrivateReplayInventory(env, checkout)).toThrow(/missing or unreadable/)

    const supplied = path.join(archive, firstReplay)
    mkdirSync(path.dirname(supplied), { recursive: true })
    writeFileSync(supplied, '{"drifted":true}')
    expect(() => readReplayFile(firstReplay, env, checkout)).toThrow(/SHA-256 mismatch/)

    const elsewhere = path.join(scratch, 'linked-replay')
    mkdirSync(elsewhere)
    rmSync(path.join(archive, firstReplay.split('/')[0]), { recursive: true, force: true })
    symlinkSync(elsewhere, path.join(archive, firstReplay.split('/')[0]), process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => readReplayFile(firstReplay, env, checkout)).toThrow(/may not traverse links/)
  })
})

