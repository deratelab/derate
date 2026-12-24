import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import { businessErrorCode, dispatchBusiness, type BusinessDispatchOptions } from '../../tools/business-cli/dispatcher'

const partNumber = 'GR0603F1000T5G00'
const buck = { command: 'calculate', calculator: 'buck', input: {
  vin: 12, vout: 5, iout: 1, fsw: 100000, deltaIl: 0.3, deltaVout: 0.05, deltaVin: 0.1, vref: 0.6
} }
const parse = { command: 'parse', category: 'resistor', partNumber }
const match = { command: 'match', category: 'resistor', coreValue: 100, package: '0603', partNumbers: [partNumber, partNumber, 'SYNTH-NONEXISTENT'] }
function options(overrides: Partial<BusinessDispatchOptions> = {}): BusinessDispatchOptions {
  return { deadline: performance.now() + 5000, signal: { aborted: false }, ...overrides }
}
function cli(input: unknown) {
  const result = spawnSync(process.execPath, ['tools/business-cli/cli.cjs'], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 15000
  })
  expect(result.status).toBe(0)
  expect(result.stderr).toBe('')
  return JSON.parse(result.stdout).result
}

describe('shared business dispatcher', () => {
  it.each([buck, parse, match])('matches the standalone business CLI for $command', async input => {
    expect(JSON.parse(JSON.stringify(await dispatchBusiness(input, options())))).toEqual(cli(input))
  })
  it.each([buck, parse, match])('checks initial cancellation and expiration for $command', async input => {
    await expect(dispatchBusiness(input, options({ signal: { aborted: true }, deadline: 0 }))).rejects.toThrow('cancelled')
    await expect(dispatchBusiness(input, options({ deadline: 0 }))).rejects.toThrow('timeout')
  })
  it('enforces caller limit before deduplication, while the original budget stays 500', async () => {
    for (const maxParts of [200, 500]) {
      const controls = maxParts === 500 ? options() : options({ maxParts })
      await expect(dispatchBusiness({ ...match, partNumbers: Array(maxParts).fill(partNumber) }, controls)).resolves.toMatchObject({ totalCount: 1 })
      await expect(dispatchBusiness({ ...match, partNumbers: Array(maxParts + 1).fill(partNumber) }, controls)).rejects.toThrow('limit-exceeded')
    }
    await expect(dispatchBusiness(match, options({ maxParts: 501 }))).rejects.toThrow('invalid-input')
  })
  it('recognizes monotonic expiry inside the evaluator without confusing it with caller cancellation', async () => {
    let checks = 0
    await expect(dispatchBusiness(match, options({ now: () => ++checks < 8 ? 1 : 5, deadline: 3 }))).rejects.toThrow('timeout')
    expect(checks).toBeGreaterThanOrEqual(8)
  })
  it('responds to cancellation after admission of a request', async () => {
    let checks = 0
    await expect(dispatchBusiness(match, options({ signal: { get aborted() { return ++checks >= 3 } } }))).rejects.toThrow('cancelled')
    expect(checks).toBeGreaterThanOrEqual(3)
  })
  it('preserves numeric validation and stable sanitized error classification', async () => {
    await expect(dispatchBusiness({ ...match, coreValue: 0 }, options())).resolves.toMatchObject({ complete: true })
    await expect(dispatchBusiness({ ...match, coreValue: 0, category: 'mlcc' }, options())).rejects.toThrow('invalid-input')
    await expect(dispatchBusiness({ ...match, coreValue: 0, category: 'inductor' }, options())).rejects.toThrow('invalid-input')
    expect(businessErrorCode(new Error('secret path'))).toBe('invalid-input')
    expect(businessErrorCode(new Error('timeout'))).toBe('timeout')
  })
  it('imports without stdin use, new signal handlers, or diagnostic output in a real process', () => {
    const root = mkdtempSync(join(tmpdir(), 'derate-dispatcher-'))
    const standalone = join(root, 'dispatcher.cjs')
    try {
      const bundle = buildSync({ entryPoints: ['tools/business-cli/dispatcher.ts'], tsconfig: 'tsconfig.tools.json',
        bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20', metafile: true })
      expect(Object.keys(bundle.metafile!.inputs).some(f => /(?:node_modules[\\/].*(?:vue|pinia|@tauri-apps)|virtual:derate-workbook)/.test(f))).toBe(false)
      writeFileSync(standalone, bundle.outputFiles[0].text, 'utf8')
      const probe = `
        const snapshot=()=>({signals:['SIGINT','SIGTERM'].map(x=>process.listenerCount(x)),data:process.stdin.listenerCount('data'),readable:process.stdin.listenerCount('readable'),flowing:process.stdin.readableFlowing});
        const before=snapshot(); const d=require(process.argv[1]); const after=snapshot();
        process.stdout.write(JSON.stringify({before,after,entry:typeof d.dispatchBusiness}));
      `
      const result = spawnSync(process.execPath, ['-e', probe, standalone], { input: '', encoding: 'utf8', timeout: 5000 })
      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      const receipt = JSON.parse(result.stdout)
      expect(receipt.entry).toBe('function')
      expect(receipt.after).toEqual(receipt.before)
    } finally {
      rmSync(standalone, { force: true })
      rmdirSync(root)
    }
  })
})
