/** Explicit synthetic cold profiles, three independent processes per suite. */
const { buildSync } = require('esbuild')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const suite = process.argv[2] || 'routing'
assert.ok(['routing','inductor','resistor'].includes(suite),'unknown cold suite')
const runDir = process.env.TAURI_VERIFY_RUN_DIR || '.agent'
const timeout = process.env.TAURI_VERIFY_COLD_TIMEOUT_MS ? Number(process.env.TAURI_VERIFY_COLD_TIMEOUT_MS) : undefined
const smoke = process.env.TAURI_VERIFY_SMOKE !== '0'
const WARMUP = smoke ? 1 : 20
const ITERATIONS = smoke ? 3 : 500
const MODE = smoke ? 'smoke' : 'full'
const root=path.resolve(__dirname,'../..')
const entry = `
export { BusinessEngine } from './src/features/materials/engine'
export { createRuleRegistry } from './src/domain/part-number/rule-core/registry'
export { cctcRule } from './src/domain/part-number/rule-core/mlcc-cctc'
export { createGrAgRule } from './src/domain/part-number/rule-core/gr-ag'
export { bundledBusinessFacts } from './src/features/materials/part-number/candidate-sources'
import referenceCatalog from './tests/fixtures/part-number/synthetic-catalog/parts.json'
export const partDatabase = referenceCatalog
export { createAllEnabledPolicySnapshot } from './src/domain/part-number/manufacturer-policy'`
const common = `const assert=require('node:assert/strict');
function stats(arr){const s=arr.slice().sort((a,b)=>a-b);return {mean:s.reduce((a,b)=>a+b,0)/s.length,p95:s[Math.ceil(s.length*0.95)-1]};}
;(async()=>{
const start = performance.now(); const m=require('./bundle.cjs'); const load=performance.now()-start;
const registry=m.createRuleRegistry([m.cctcRule,m.createGrAgRule('GR'),m.createGrAgRule('AG')]);
const facts=m.bundledBusinessFacts(m.partDatabase,{module:'verify-${suite==='routing'?'':suite+'-'}process-cold',sha256:'0'.repeat(64)});
const policy=${suite === "resistor" ? "m.createAllEnabledPolicySnapshot()" : "undefined"}; const engine=new m.BusinessEngine(registry); let sequence=0;
const run=async input=>{const view=await engine.run({id:${suite === 'routing' ? "'cold-resistor'" : suite === 'inductor' ? "'cold-inductor-'+(++sequence)" : "'cold-'+(++sequence)"},input,facts,policy:policy||m.createAllEnabledPolicySnapshot(),preferredManufacturers:[],budgetMs:10000},{aborted:false});const decisions=engine.page(view.id,0,1000);if(${suite !== 'routing'}) engine.release(view.id);return {view,decisions};};
const warmOf=async input=>{for(let i=0;i<${WARMUP};i++) await run(input); const h=[]; for(let i=0;i<${ITERATIONS};i++){const s=performance.now();await run(input);h.push(performance.now()-s);} return stats(h);};
`
const scenarios={
 routing:`const runStart=performance.now();const {view,decisions}=await run({kind:'text',category:'resistor',text:'10kΩ 0603'});assert(decisions.some(x=>x.fact.entry.partNumber==='TEST-ORBIT-R-A'),'offline reference fixture recall missing');console.log(JSON.stringify({pid:process.pid,category:'resistor',moduleInitializationMs:load,firstRequestMs:performance.now()-runStart,evaluatedCount:view.evaluatedCount,complete:view.complete,candidates:decisions.length}));`,
 inductor:`const t = performance.now();
const first = await run({kind:'text',category:'inductor',text:'10uH'});
const firstRequestMs = performance.now() - t;
assert(first.decisions.some(d => d.fact.entry.partNumber === 'TEST-ORBIT-L-A'), 'offline inductor fixture recall missing');
const form = {kind:'form',input:{category:'inductor',fields:{inductance:'10uH',package:'3.2x2.5mm',dcr:'500mΩ',tolerance:'±20%',current:'1A',raw:'10uH DCR 500mΩ Isat 1A Irms 1A'}}};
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
`,
 resistor:`const form = (fields) => ({ kind: 'form', input: { category: 'resistor', fields: { power: '', voltage: '', raw: '', ...fields } } });
const t = performance.now();
const first = await run({ kind: 'text', text: '10kΩ 0603' });
const firstRequestMs = performance.now() - t;
assert(first.decisions.some(d => d.fact.entry.partNumber === 'TEST-ORBIT-R-A'), 'independent resistor recall missing');
const typed = form({ resistance: '10k', package: '0603', tolerance: '±1%', power: '1/16W' });
const zero = form({ resistance: '0R', package: '0402', tolerance: '±1%' });
const unitless = form({ resistance: '10', package: '', tolerance: '' });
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
`
}
const implementations={inductor:[
  'src/features/materials/engine.ts',
  'src/domain/part-number/rule-core/business-parser.ts',
  'src/domain/part-number/rule-core/business-assets.ts',
  'src/domain/part-number/rule-core/business-identities.ts',
  'src/features/materials/part-number/candidate-sources.ts',
  'src/features/materials/part-number/candidate-evaluation.ts',
  'src/features/materials/part-number/input-understanding.ts',
  'src/domain/part-number/categories/inductor/spec.ts',
  'src/features/materials/part-number/categories/inductor/projection.ts',
  'src/domain/part-number/categories/inductor/semantics.ts',
  'tests/fixtures/part-number/synthetic-catalog/parts.json',
  'src/domain/part-number/manufacturer-policy.ts',
  'src/domain/part-number/rules/inductor/tdk.definitions.ts'
],resistor:[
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
]}
const names={routing:'process-cold-receipt.json',inductor:'inductor-process-cold.json',resistor:'resistor-process-cold.json'}
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'derate-cold-'))
try {
 fs.mkdirSync(runDir,{recursive:true})
 buildSync({stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,platform:'node',format:'cjs',outfile:path.join(temp,'bundle.cjs'),alias:{'@':path.join(root,'src')},logLevel:'error'})
 const worker=path.join(temp,'worker.cjs');fs.writeFileSync(worker,common+scenarios[suite]+`})().catch(e=>{console.error(e);process.exitCode=1});`)
 const samples=[];for(let i=0;i<3;i++){const r=spawnSync(process.execPath,[worker],{encoding:'utf8',timeout});assert.equal(r.status,0,r.stderr||r.stdout);samples.push(JSON.parse(r.stdout))}
 assert.equal(new Set(samples.map(s=>s.pid)).size,3,'processes must be independent')
 const implementation=Object.fromEntries((implementations[suite]||[]).map(file=>[file,fs.existsSync(path.join(root,file)) ? crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex') : 'MISSING']))
 fs.writeFileSync(process.argv[3]||path.join(runDir,names[suite]),JSON.stringify(suite==='routing'?samples:{mode:MODE,warmup:WARMUP,iterations:ITERATIONS,implementation,samples},null,2))
 console.log('PASS 3 independent material engine cold processes',suite)
}finally{fs.rmSync(temp,{recursive:true,force:true})}
