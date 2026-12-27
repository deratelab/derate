import { describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { calculateBuck } from '@/domain/electrical'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'

const cli = join(process.cwd(), 'tools/business-cli/cli.cjs')
function run(input: unknown, target = cli) {
  const result = spawnSync(process.execPath, [target], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024
  })
  expect(result.error).toBeUndefined()
  return { status: result.status, response: JSON.parse(result.stdout) }
}
const partNumber = 'GR0603F1000T5G00'
const buck = { vin: 12, vout: 5, iout: 1, fsw: 100000, deltaIl: 0.3, deltaVout: 0.05, deltaVin: 0.1, vref: 0.6 }

describe('standalone business CLI', () => {
  it('matches the shared Buck calculator and independently derived duty cycle and inductance', () => {
    const result = run({ command: 'calculate', calculator: 'buck', input: buck })
    expect(result.status).toBe(0)
    expect(result.response.result).toEqual(calculateBuck(buck))
    expect(result.response.result.dutyCycle).toBeCloseTo(5 / 12)
    expect(result.response.result.inductance).toBeCloseTo(7 * 5 / 12 / 30000, 10)
  })
  it('matches the shared parser without certifying the known rule-derived PN', () => {
    const result = run({ command: 'parse', category: 'resistor', partNumber })
    expect(result.status).toBe(0)
    expect(result.response.result).toEqual(parseBusinessPartNumber({ kind: 'parse', category: 'resistor', partNumber }))
    expect(result.response.result.matches[0]).toMatchObject({ skuVerified: false, provenance: 'rule-parsed' })
  })
  it('filters caller PNs by SI specification without granting authority', () => {
    const result = run({ command: 'match', category: 'resistor', coreValue: 100, package: '0603',
      partNumbers: [partNumber, partNumber, 'unknown'] })
    expect(result.status).toBe(0)
    expect(result.response.result).toMatchObject({ complete: true, totalCount: 1, candidates: [
      { fact: { entry: { partNumber }, source: 'rule-parsed' }, eligibleForVerifiedSelection: false, automaticApplication: false }
    ] })
    expect(result.response.result.candidates[0].comparison).not.toHaveProperty('entry')
    expect(result.response.result.candidates[0].comparison).not.toHaveProperty('grPn')
    expect(result.response.result.candidates[0].comparison.hardMatched).toBe(true)
    const wrongValue = run({ command: 'match', category: 'resistor', coreValue: 123, partNumbers: [partNumber] })
    expect(wrongValue.response.result.totalCount).toBe(0)
    const zeroResistor = run({ command: 'match', category: 'resistor', coreValue: 0, partNumbers: ['GR0603J0000T5G00'] })
    expect(zeroResistor.status).toBe(0)
    expect(zeroResistor.response.ok).toBe(true)
  })
  it.each([
    [{ command: 'query', path: 'user.sqlite' }, 2, 'unsupported-command'],
    [{ command: 'parse', partNumber, file: 'anything' }, 2, 'invalid-input'],
    [{ command: 'calculate', calculator: 'buck', input: { ...buck, vin: '12' } }, 2, 'invalid-input'],
    [{ command: 'match', category: 'mlcc', coreValue: 0, partNumbers: [partNumber] }, 2, 'invalid-input'],
    [{ command: 'match', category: 'inductor', coreValue: 0, partNumbers: [partNumber] }, 2, 'invalid-input'],
    [{ command: 'match', category: 'resistor', coreValue: 100, partNumbers: Array(501).fill(partNumber) }, 3, 'limit-exceeded'],
    [{ command: 'parse', partNumber: 'x'.repeat(270000) }, 3, 'limit-exceeded']
  ] as const)('rejects invalid, unauthorized or over-budget requests %#', (input, status, code) => {
    const result = run(input)
    expect(result.status).toBe(status)
    expect(result.response).toEqual({ ok: false, error: { code } })
  })
  it('times out an input stream with no EOF', async () => {
    const child = spawn(process.execPath, [cli], { stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    try {
      const status = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      expect(status).toBe(3)
      expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual({ ok: false, error: { code: 'timeout' } })
    } finally { if (child.exitCode === null) child.kill() }
  }, 15000)
  it('runs the dependency-free emitted bundle outside the repository', () => {
    const root = mkdtempSync(join(tmpdir(), 'derate-business-cli-'))
    try {
      const built = spawnSync(process.execPath, [cli, '--bundle'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
      expect(built.status).toBe(0)
      const standalone = join(root, 'business.cjs')
      writeFileSync(standalone, built.stdout, 'utf8')
      expect(run({ command: 'parse', partNumber }, standalone)).toEqual(run({ command: 'parse', partNumber }))
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
