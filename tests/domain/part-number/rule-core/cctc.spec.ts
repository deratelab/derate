import { describe, expect, it } from 'vitest'
import { cctcRule, CCTC_RULE_ID } from '@/domain/part-number/rule-core/mlcc-cctc'
import type { RuleChunk } from '@/domain/part-number/rule-core/types'
import {
  cctcMatrixBlocks,
  cctcTccMatrixFactBatchesForRequest
} from '@/domain/part-number/rules/mlcc/cctc-tcc-matrix'

const KNOWN = 'TCC0603X7R104K500CT'

describe('CCTC TCC rule core', () => {
  it('parses a manufacturer-confirmed literal PN against the joint matrix', () => {
    expect(cctcRule.identity.ruleId).toBe(CCTC_RULE_ID)
    const parsed = cctcRule.parse(KNOWN)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.fields.package).toBe('0603')
      expect(parsed.fields.dielectric).toBe('X7R')
      expect(Number(parsed.fields.capacitanceF)).toBeCloseTo(1e-7, 12)
      expect(parsed.fields.voltage).toContain('50')
      expect(parsed.fields.tolerance).toContain('10')
    }
  })

  it('derives the same PN from an empty catalog (no catalog dependency)', () => {
    const generated = cctcRule.generate(
      { packageEia: '0603', capacitanceF: 1e-7, dielectric: 'X7R' },
      { limit: 500 }
    )
    const partNumbers = generated.candidates.map((candidate) => candidate.partNumber)
    expect(generated.rejected).toEqual([])
    expect(partNumbers).toContain(KNOWN)
    const known = generated.candidates.find((candidate) => candidate.partNumber === KNOWN)
    expect(known?.evidence?.kind).toBe('manufacturer-confirmed-pn')
    expect(known?.assumptions.length).toBeGreaterThan(0)
    expect([...partNumbers].sort()).toEqual(partNumbers)
  })

  it('rejects unsupported combinations and malformed PNs without substitution', () => {
    expect(
      cctcRule.generate(
        { packageEia: '0603', capacitanceF: 1.23e-10, dielectric: 'X7R' },
        { limit: 10 }
      ).rejected[0]?.code
    ).toBe('matrix-miss')
    expect(
      cctcRule.generate({ packageEia: '', capacitanceF: 1e-7 }, { limit: 10 }).rejected[0]?.code
    ).toBe('invalid-input')
    expect(cctcRule.parse('TCC0603X7R104K500CZ')).toMatchObject({ ok: false })
    expect(cctcRule.parse('NOPE')).toMatchObject({ ok: false, code: 'invalid-input' })
  })

  it('honors the limit deterministically', () => {
    const first = cctcRule.generate(
      { packageEia: '0603', capacitanceF: 1e-7, dielectric: 'X7R' },
      { limit: 3 }
    )
    const second = cctcRule.generate(
      { packageEia: '0603', capacitanceF: 1e-7, dielectric: 'X7R' },
      { limit: 3 }
    )
    expect(first.candidates).toHaveLength(3)
    expect(first.candidates.map((candidate) => candidate.partNumber)).toEqual(
      second.candidates.map((candidate) => candidate.partNumber)
    )
  })

  it('yields bounded candidate chunks for an input with more than one chunk worth of members', () => {
    // 0603/100nF 覆盖 C0G/X7R/X5R，实际成员数 > 32，能真实产生多个候选块。
    const fields = { packageEia: '0603', capacitanceF: 1e-7 }
    const chunks = [...cctcRule.generateChunked(fields, { limit: 500 })]
    const candidateChunks = chunks.filter((chunk) => chunk.candidates.length > 0)
    const generated = cctcRule.generate(fields, { limit: 500 })
    const partNumbers = chunks.flatMap((chunk) =>
      chunk.candidates.map((candidate) => candidate.partNumber)
    )

    expect(candidateChunks.length).toBeGreaterThan(1)
    expect(candidateChunks.every((chunk) => chunk.candidates.length <= 32)).toBe(true)
    expect(partNumbers.length).toBeGreaterThan(32)
    expect(partNumbers).toEqual(generated.candidates.map((candidate) => candidate.partNumber))
    expect([...partNumbers].sort()).toEqual(partNumbers)
  })

  it('yields a matrix batch before the full package scan is exhausted', () => {
    const totalRows = cctcMatrixBlocks('0603').filter((block) => block.packageEia === '0603').reduce(
      (sum, block) => sum + block.rows.length,
      0
    )
    let checks = 0
    const batches: unknown[] = []
    for (const batch of cctcTccMatrixFactBatchesForRequest('0603', 1e-7, undefined, () => {
      checks += 1
      return checks > 40
    })) {
      batches.push(batch)
    }
    expect(totalRows).toBeGreaterThan(41)
    expect(batches.length).toBeGreaterThan(0)
    expect(checks).toBeLessThan(totalRows)
    expect(checks).toBeLessThanOrEqual(41)
  })

  it('yields empty progress chunks during matrix scanning and stops mid-scan on cancellation', () => {
    const fields = { packageEia: '0603', capacitanceF: 1e-7, dielectric: 'X7R' }
    const signal = { aborted: false }
    const chunks: RuleChunk[] = []
    for (const chunk of cctcRule.generateChunked(fields, { limit: 500, signal })) {
      chunks.push(chunk)
      // 第一个块必须出现在扫描/展开期间，而不是全部矩阵收集完之后。
      if (chunks.length === 1) signal.aborted = true
    }
    expect(chunks).toEqual([{ candidates: [], rejected: [] }])

    const all = [...cctcRule.generateChunked(fields, { limit: 500 })]
    expect(all.some((chunk) => chunk.candidates.length === 0 && chunk.rejected.length === 0)).toBe(
      true
    )
    expect([
      ...cctcRule.generateChunked(fields, { limit: 500, signal: { aborted: true } })
    ]).toEqual([])
    expect([
      ...cctcRule.generateChunked(fields, { limit: 500, deadline: 1, now: () => 100 })
    ]).toEqual([])
  })

  it('keeps exact IEEE-754 decimal capacitance for 10uF (106) without 9.999999999999999uF drift', () => {
    const generated = cctcRule.generate({ packageEia: '0603', capacitanceF: 1e-5 }, { limit: 50 })
    expect(generated.candidates.length).toBeGreaterThan(0)
    const sample = generated.candidates.find((c) => c.partNumber === 'TCC0603X5R106J6R3CT')
    expect(sample).toBeDefined()
    expect(Number(sample?.fields.capacitanceF)).toBe(1e-5)
    expect(String(sample?.fields.capacitanceF)).not.toContain('99999')
  })
})
