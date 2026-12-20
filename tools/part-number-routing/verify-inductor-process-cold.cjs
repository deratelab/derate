/** Material engine inductor text/form/BOM cold path in independent processes. */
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
export { BusinessEngine } from './src/features/materials/engine'
export { createRuleRegistry } from './src/domain/part-number/rule-core/registry'
export { cctcRule } from './src/domain/part-number/rule-core/mlcc-cctc'
export { createGrAgRule } from './src/domain/part-number/rule-core/gr-ag'
export { bundledBusinessFacts } from './src/features/materials/part-number/candidate-sources'
import referenceCatalog from './tests/fixtures/part-number/synthetic-catalog/parts.json'
export const partDatabase = referenceCatalog
export { createAllEnabledPolicySnapshot } from './src/domain/part-number/manufacturer-policy';`
await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(RUN_DIR, 'inductor-cold-bundle.cjs'),
  alias: { '@': path.resolve('src') }, logLevel: 'error'
})
const worker = `
const assert = require('node:assert/strict');
function stats(arr){const s=arr.slice().sort((a,b)=>a-b);return {mean:s.reduce((a,b)=>a+b,0)/s.length,p95:s[Math.ceil(s.length*0.95)-1]};}
(async () => {
const start = performance.now();
const m = require('./inductor-cold-bundle.cjs');
const load = performance.now() - start;
const registry = m.createRuleRegistry([m.cctcRule, m.createGrAgRule('GR'), m.createGrAgRule('AG')]);
const facts = m.bundledBusinessFacts(m.partDatabase, { module: 'verify-inductor-process-cold', sha256: '0'.repeat(64) });
const engine = new m.BusinessEngine(registry);
let sequence = 0;
const run = async (input) => {
  const id = 'cold-inductor-' + (++sequence);
  const view = await engine.run({ id, input, facts, policy: m.createAllEnabledPolicySnapshot(), preferredManufacturers: [], budgetMs: 10000 }, { aborted: false });
  const decisions = engine.page(view.id, 0, 1000);
  engine.release(view.id);
  return { view, decisions };
};
const t = performance.now();
const first = await run({kind:'text',category:'inductor',text:'10uH'});
const firstRequestMs = performance.now() - t;
assert(first.decisions.some(d => d.fact.entry.partNumber === 'TEST-ORBIT-L-A'), 'offline inductor fixture recall missing');
const form = {kind:'form',input:{category:'inductor',fields:{inductance:'10uH',package:'3.2x2.5mm',dcr:'500mΩ',tolerance:'±20%',current:'1A',raw:'10uH DCR 500mΩ Isat 1A Irms 1A'}}};
const warmOf = async (input) => {
  for(let i=0;i<${WARMUP};i++) await run(input);
  const hot=[];
  for(let i=0;i<${ITERATIONS};i++) {const s=performance.now(); await run(input); hot.push(performance.now()-s);}
  return stats(hot);
};
const typedWarm = await warmOf(form);
assert((await run(form)).view.complete, 'typed inductor request incomplete');
const bomStart=performance.now();
for(let i=0;i<20;i++) {
 const result = await run({kind:'bom',input:{context:'FULL_BOM_ROW',category:'inductor',text:'10uH DCR 500mΩ Isat 1A Irms 1A'}});
 assert(result.view.complete, 'BOM request incomplete');
 if((i+1)%10===0) await new Promise(resolve=>setImmediate(resolve));
}
const bom20Ms=performance.now()-bomStart;
console.log(JSON.stringify({pid:process.pid,category:'inductor',input:'10uH',target:'TEST-ORBIT-L-A',mode:'${MODE}',warmup:${WARMUP},iterations:${ITERATIONS},
moduleInitializationMs:load,firstRequestMs,typedWarmMeanMs:typedWarm.mean,typedWarmP95Ms:typedWarm.p95,bom20Ms}));
})().catch(e=>{console.error(e);process.exitCode=1});`
fs.writeFileSync(path.join(RUN_DIR, 'inductor-cold-worker.cjs'), worker)
const samples = []
for (let i = 0; i < 3; i++) {
  const result = spawnSync(process.execPath, [path.join(RUN_DIR, 'inductor-cold-worker.cjs')], { encoding: 'utf8', timeout: COLD_TIMEOUT_MS })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  samples.push(JSON.parse(result.stdout))
}
assert.equal(new Set(samples.map(s => s.pid)).size, 3)
const implementation = Object.fromEntries([
  'src/features/materials/engine.ts',
  'src/domain/part-number/rule-core/business-parser.ts',
  'src/domain/part-number/rule-core/business-assets.ts',
  'src/domain/part-number/rule-core/business-identities.ts',
  'src/features/materials/part-number/candidate-sources.ts',
  'src/features/materials/part-number/candidate-evaluation.ts',
  'src/features/materials/part-number/input-understanding.ts',
  'src/features/materials/part-number/categories/inductor/spec.ts',
  'src/features/materials/part-number/categories/inductor/projection.ts',
  'src/features/materials/part-number/categories/inductor/semantics.ts',
  'tests/fixtures/part-number/synthetic-catalog/parts.json',
  'src/domain/part-number/manufacturer-policy.ts',
  'src/domain/part-number/rules/inductor/tdk.definitions.ts'
].map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]))
const output = process.argv[2] || path.join(RUN_DIR, 'inductor-process-cold.json')
fs.writeFileSync(output, JSON.stringify({ mode: MODE, warmup: WARMUP, iterations: ITERATIONS, implementation, samples }, null, 2))
console.log(`PASS 3 independent material inductor processes (${MODE}: warmup=${WARMUP}, iterations=${ITERATIONS}), text/form/BOM:`, output)
})().catch(error => { console.error(error); process.exitCode = 1 })
