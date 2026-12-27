import { businessTool } from '../../tools/mcp-server/business-tools'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { materialRules } from '@/domain/part-number/rule-core/defaults'
import { evaluateBusinessPool } from '@/features/materials/part-number/candidate-evaluation'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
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

it('keeps CLI and both MCP match modes aligned with the shared evaluator on submitted subsets without expansion or selection', async () => {
  const validParts = ['GR0402J9R95TAG00', 'AG0402J9R95TAG00', 'GR0402F9R95TAG00', 'GR0201F9R95TBG00', 'GR0603J9R95T5G00']
  const parsedFacts = validParts.map((partNumber) => {
    const parsed = materialRules.parse!({ kind: 'parse', partNumber, category: 'resistor' })
    if (parsed.status !== 'matched') throw Error('expected matched fixture PN: ' + partNumber)
    const match = parsed.matches[0]
    const fact = parsedBusinessFact(match)
    const capability = materialRules.capabilities.find((item) => item.ruleId === match.ruleId)
    return capability ? { ...fact, entry: { ...fact.entry, series: capability.seriesCode } } : fact
  })
  const sharedPool = evaluateBusinessPool({
    request: { category: 'resistor', coreValue: 9.95, capability: {}, textTokens: [] },
    mode: 'spec',
    facts: parsedFacts,
    policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [],
    enumerationComplete: true
  })
  const sharedDecisions = sharedPool.page(0, 100)
  const expectedOrder = sharedDecisions.map((row) => row.fact.entry.partNumber)

  const submitted = [...validParts].reverse().concat(validParts[0], 'UNKNOWN-PN')
  const args = { category: 'resistor', coreValue: 9.95, partNumbers: submitted }
  const input = { command: 'match', ...args }
  const standalone = cli(input)
  const result = await dispatchBusiness(input, options())
  expect(JSON.parse(JSON.stringify(result))).toEqual(standalone)
  if (!('candidates' in result)) throw Error('expected match output')
  expect(result.candidates.map((row) => row.fact.entry.partNumber)).toEqual(expectedOrder)
  expect(result).toMatchObject({
    complete: true,
    totalCount: 5,
    availableCount: 5,
    returnedCount: 5,
    excluded: [{ partNumber: 'UNKNOWN-PN' }]
  })

  // Permuted inputs without duplicates or with extra duplicates preserve the same shared-evaluator order.
  const permuted = await dispatchBusiness(
    { command: 'match', category: 'resistor', coreValue: 9.95, partNumbers: [validParts[3], validParts[0], validParts[4], validParts[2], validParts[1]] },
    options()
  )
  if (!('candidates' in permuted)) throw Error('expected match output')
  expect(permuted.candidates.map((row) => row.fact.entry.partNumber)).toEqual(expectedOrder)

  for (const modern of [true, false]) {
    const output = await businessTool('parse_part_number', args, { modern, id: 1,
      deadline: performance.now() + 5000, signal: new AbortController().signal })
    const data = output.structuredContent as { candidates: Record<string, unknown>[] }
    expect(data).toMatchObject({
      schemaVersion: 'derate.mcp/1.0',
      authority: 'read-only',
      grantsLocalTrust: false,
      automaticRecommendationAllowed: false,
      complete: true,
      inputCount: 7,
      checkedCount: 7,
      total: 5,
      returnedCount: 5,
      omittedCount: 0,
      excluded: result.excluded
    })
    expect(data.candidates).toHaveLength(5)
    for (const [index, candidate] of data.candidates.entries()) {
      const row = result.candidates[index]
      const shared = sharedDecisions[index]
      expect(row).toMatchObject({
        compatible: shared.compatible,
        automaticApplication: false,
        eligibleForVerifiedSelection: false
      })
      expect(candidate).toMatchObject({
        partNumber: expectedOrder[index],
        compatible: shared.compatible,
        provenance: 'rule-parsed',
        skuVerified: false,
        automaticApplication: false,
        eligibleForVerifiedSelection: false
      })
      for (const key of ['score', 'submittedScore', 'coverage'] as const) {
        expect(candidate[key]).toBe(row.comparison.specMatch?.[key])
        expect(row.comparison.specMatch?.[key]).toBe(shared.comparison.specMatch?.[key])
      }
      expect(candidate).not.toHaveProperty('judgment')
    }
  }
})
