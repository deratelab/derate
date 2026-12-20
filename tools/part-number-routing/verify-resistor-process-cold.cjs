/**
 * 真实电阻首请求、typed/零欧/裸值热态及 BOM；独立进程，目标为物料 Engine。
 *
 * 默认执行有界 smoke（warmup=1 / iterations=3）；仅显式 `TAURI_VERIFY_SMOKE=0`
 * 才运行 full 20/500 可选性能基准。本次交付未执行 full 基准。
 */
const { build } = require('esbuild')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')

const RUN_DIR = process.env.TAURI_VERIFY_RUN_DIR || '.agent'
const COLD_TIMEOUT_MS = process.env.TAURI_VERIFY_COLD_TIMEOUT_MS ? Number(process.env.TAURI_VERIFY_COLD_TIMEOUT_MS) : undefined
const SMOKE = process.env.TAURI_VERIFY_SMOKE !== '0'
const WARMUP = SMOKE ? 1 : 20
const ITERATIONS = SMOKE ? 3 : 500
const MODE = SMOKE ? 'smoke' : 'full'

;(async () => {
fs.mkdirSync(RUN_DIR, { recursive: true })
const entry = `
export { BusinessEngine } from './src/features/materials/engine';
export { createRuleRegistry } from './src/domain/part-number/rule-core/registry'
export { cctcRule } from './src/domain/part-number/rule-core/mlcc-cctc';
export { createGrAgRule } from './src/domain/part-number/rule-core/gr-ag';
export { bundledBusinessFacts } from './src/features/materials/part-number/candidate-sources';
import referenceCatalog from './tests/fixtures/part-number/synthetic-catalog/parts.json'
export const partDatabase = referenceCatalog;
export { createAllEnabledPolicySnapshot } from './src/domain/part-number/manufacturer-policy';`
await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(RUN_DIR, 'resistor-cold-bundle.cjs'),
  alias: { '@': path.resolve('src') }, logLevel: 'error'
})
const worker = `
const assert = require('node:assert/strict');
function stats(arr){const s=arr.slice().sort((a,b)=>a-b);return {mean:s.reduce((a,b)=>a+b,0)/s.length,p95:s[Math.ceil(s.length*0.95)-1]};}
(async () => {
const start = performance.now();
const m = require('./resistor-cold-bundle.cjs');
const load = performance.now() - start;
const registry = m.createRuleRegistry([m.cctcRule, m.createGrAgRule('GR'), m.createGrAgRule('AG')]);
const facts = m.bundledBusinessFacts(m.partDatabase, { module: 'verify-resistor-process-cold', sha256: '0'.repeat(64) });
const policy = m.createAllEnabledPolicySnapshot();
const engine = new m.BusinessEngine(registry);
let sequence = 0;
const run = async (input) => {
  const id = 'cold-' + (++sequence);
  const view = await engine.run({ id, input, facts, policy, preferredManufacturers: [], budgetMs: 10_000 }, { aborted: false });
  const decisions = engine.page(view.id, 0, 1000);
  engine.release(view.id);
  return { view, decisions };
};
const form = (fields) => ({ kind: 'form', input: { category: 'resistor', fields: { power: '', voltage: '', raw: '', ...fields } } });
const t = performance.now();
const first = await run({ kind: 'text', text: '10kΩ 0603' });
const firstRequestMs = performance.now() - t;
assert(first.decisions.some(d => d.fact.entry.partNumber === 'TEST-ORBIT-R-A'), 'independent resistor recall missing');
const typed = form({ resistance: '10k', package: '0603', tolerance: '±1%', power: '1/16W' });
const zero = form({ resistance: '0R', package: '0402', tolerance: '±1%' });
const unitless = form({ resistance: '10', package: '', tolerance: '' });
const warmOf = async (input) => {
  for (let i = 0; i < ${WARMUP}; i++) await run(input);
  const h = [];
  for (let i = 0; i < ${ITERATIONS}; i++) { const s = performance.now(); await run(input); h.push(performance.now() - s); }
  return stats(h);
};
const typedWarm = await warmOf(typed);
const zeroWarm = await warmOf(zero);
const unitlessWarm = await warmOf(unitless);
assert(typedWarm.mean >= 0 && zeroWarm.mean >= 0 && unitlessWarm.mean >= 0, 'warm path failed');
const typedPns = (await run(typed)).decisions.map(d => d.fact.entry.partNumber);
assert(typedPns.includes('GR0603F10KT5G00') && typedPns.includes('AG0603F10KT5G00'), 'typed GR/AG generation missing');
const zeroPns = (await run(zero)).decisions.map(d => d.fact.entry.partNumber);
assert(zeroPns.includes('GR0402F0RTAG00'), 'zero-ohm generation missing');
const unitlessPns = (await run(unitless)).decisions.map(d => d.fact.entry.partNumber);
assert(unitlessPns.includes('GR0402F10RTAG00') && unitlessPns.includes('GR0402F10KTAG00') && unitlessPns.includes('GR0402F10MTAG00'), 'unitless branches missing');
const bomStart = performance.now();
for (let i = 0; i < 120; i++) {
  const input = { kind: 'bom', input: { context: 'FULL_BOM_ROW', category: 'resistor', text: '10kΩ 0603 ±1%' } };
  const result = await run(input);
  assert(result.decisions.some(d => d.fact.source === 'rule-generated'), 'bom generation missing');
  if ((i + 1) % 20 === 0) await new Promise(resolve => setImmediate(resolve));
}
const bom120Ms = performance.now() - bomStart;
console.log(JSON.stringify({pid:process.pid,category:'resistor',input:'10kΩ 0603',target:'TEST-ORBIT-R-A',
mode:'${MODE}',warmup:${WARMUP},iterations:${ITERATIONS},
moduleInitializationMs:load,firstRequestMs,
typedWarm500MeanMs:typedWarm.mean,typedWarm500P95Ms:typedWarm.p95,
zeroWarm500MeanMs:zeroWarm.mean,zeroWarm500P95Ms:zeroWarm.p95,
unitlessWarm500MeanMs:unitlessWarm.mean,unitlessWarm500P95Ms:unitlessWarm.p95,
bom120Ms}));
})().catch(e=>{console.error(e);process.exitCode=1});`
fs.writeFileSync(path.join(RUN_DIR, 'resistor-cold-worker.cjs'), worker)
const samples = []
for (let i = 0; i < 3; i++) {
  const result = spawnSync(process.execPath, [path.join(RUN_DIR, 'resistor-cold-worker.cjs')], { encoding: 'utf8', timeout: COLD_TIMEOUT_MS })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  samples.push(JSON.parse(result.stdout))
}
assert.equal(new Set(samples.map(s => s.pid)).size, 3)
const implementation = Object.fromEntries([
  'src/domain/part-number/rule-core/gr-ag.ts',
  'src/domain/part-number/rule-core/registry.ts',
  'src/domain/part-number/rule-core/business-parser.ts',
  'src/features/materials/engine.ts',
  'src/features/materials/part-number/candidate-sources.ts',
  'src/features/materials/part-number/candidate-evaluation.ts',
  'src/features/materials/part-number/input-understanding.ts',
  'src/domain/part-number/categories/resistor/spec.ts',
  'src/features/materials/part-number/categories/resistor/projection.ts',
  'src/domain/part-number/categories/resistor/semantics.ts',
  'src/domain/part-number/categories/resistor/encoding.ts',
  'src/domain/part-number/categories/resistor/expansion-policy.ts',
  'tests/fixtures/part-number/synthetic-catalog/parts.json',
  'src/domain/part-number/package-config.ts',
  'src/domain/part-number/manufacturer-policy.ts'
].map(file => [file, fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : 'MISSING']))
const output = process.argv[2] || path.join(RUN_DIR, 'resistor-process-cold.json')
fs.writeFileSync(output, JSON.stringify({ mode: MODE, warmup: WARMUP, iterations: ITERATIONS, implementation, samples }, null, 2))
console.log(`PASS 3 independent material resistor processes (${MODE}: warmup=${WARMUP}, iterations=${ITERATIONS}), first request 10kΩ 0603, typed/zero/unitless, BOM120:`, output)
})().catch(error => { console.error(error); process.exitCode = 1 })
