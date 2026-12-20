const { buildSync } = require('esbuild')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const RUN_DIR = process.env.TAURI_VERIFY_RUN_DIR || '.agent'
const COLD_TIMEOUT_MS = process.env.TAURI_VERIFY_COLD_TIMEOUT_MS ? Number(process.env.TAURI_VERIFY_COLD_TIMEOUT_MS) : undefined
fs.mkdirSync(RUN_DIR, { recursive: true })
const BUNDLE = path.join(RUN_DIR, 'cold-bundle.cjs')
const WORKER = path.join(RUN_DIR, 'cold-worker.cjs')
const entry = `
export { BusinessEngine } from './src/features/materials/engine'
export { createRuleRegistry } from './src/domain/part-number/rule-core/registry'
export { cctcRule } from './src/domain/part-number/rule-core/mlcc-cctc'
export { createGrAgRule } from './src/domain/part-number/rule-core/gr-ag'
export { bundledBusinessFacts } from './src/features/materials/part-number/candidate-sources'
import referenceCatalog from './tests/fixtures/part-number/synthetic-catalog/parts.json'
export const partDatabase = referenceCatalog
export { createAllEnabledPolicySnapshot } from './src/domain/part-number/manufacturer-policy'`
buildSync({
  stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: 'cold-entry.ts', loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', outfile: BUNDLE,
  alias: { '@': path.resolve('src') }, logLevel: 'error'
})
const worker = `
const assert = require('node:assert/strict')
;(async () => {
  const started = performance.now()
  const m = require('./cold-bundle.cjs')
  const moduleInitializationMs = performance.now() - started
  const registry = m.createRuleRegistry([m.cctcRule, m.createGrAgRule('GR'), m.createGrAgRule('AG')])
  const facts = m.bundledBusinessFacts(m.partDatabase, { module: 'verify-process-cold', sha256: '0'.repeat(64) })
  const engine = new m.BusinessEngine(registry)
  const runStart = performance.now()
  const view = await engine.run({
    id: 'cold-resistor', input: { kind: 'text', category: 'resistor', text: '10kΩ 0603' }, facts,
    policy: m.createAllEnabledPolicySnapshot(), preferredManufacturers: [], budgetMs: 10000
  }, { aborted: false })
  const decisions = engine.page(view.id, 0, 1000)
  assert(decisions.some(x => x.fact.entry.partNumber === 'TEST-ORBIT-R-A'), 'offline reference fixture recall missing')
  console.log(JSON.stringify({ pid: process.pid, category: 'resistor', moduleInitializationMs,
    firstRequestMs: performance.now() - runStart, evaluatedCount: view.evaluatedCount,
    complete: view.complete, candidates: decisions.length }))
})().catch(error => { console.error(error); process.exitCode = 1 })`
fs.writeFileSync(WORKER, worker)
const receipts = []
for (let sample = 0; sample < 3; sample++) {
  const result = spawnSync(process.execPath, [WORKER], { encoding: 'utf8', timeout: COLD_TIMEOUT_MS })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  receipts.push(JSON.parse(result.stdout))
}
assert.equal(new Set(receipts.map(x => x.pid)).size, 3, 'processes must be independent')
fs.writeFileSync(path.join(RUN_DIR, 'process-cold-receipt.json'), JSON.stringify(receipts, null, 2))
console.log('PASS 3 independent material engine cold processes', JSON.stringify(receipts))
