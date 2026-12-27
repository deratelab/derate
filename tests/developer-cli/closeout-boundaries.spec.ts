import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const cli = path.join(root, 'tools/developer-cli/verify.cjs')
function command(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: root })
}
function probe(code: string) {
  return spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: root })
}

// 每种解析器只启动一次真实 Node 子进程。逐份覆盖同一路径，仍由正式解析器从磁盘读取。
function parseReceipts(file: string, method: 'parseBrowserReceipt' | 'parseColdReceipt', docs: unknown[], suite?: string) {
  const result = probe(`const report = require('./tools/developer-cli/lib/report.cjs')
    const file = ${JSON.stringify(file)}
    for (const doc of ${JSON.stringify(docs)}) {
      require('node:fs').writeFileSync(file, JSON.stringify(doc))
      console.log(JSON.stringify(report.${method}(file, ${JSON.stringify(suite)})))
    }`)
  expect(result.status, result.stderr).toBe(0)
  const lines = result.stdout.trim().split(/\r?\n/)
  expect(lines).toHaveLength(docs.length)
  return lines.map(line => JSON.parse(line) as unknown)
}

function temporary(fn: (dir: string) => void) {
  mkdirSync('.agent', { recursive: true })
  const dir = mkdtempSync(path.join(root, '.agent/closeout-test-'))
  try { fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

describe('Closeout 传输与证据阻断边界', () => {
  it('器件库收据必须完整覆盖八个成功场景，拒绝漏项、重复、失败、页面异常和外发', () => {
    temporary(dir => {
      const cases = [
        'settings-route-and-embedded-reference', 'impacts-and-explicit-source-replacement',
        'generation-fenced-order-and-selection-control', 'exact-identity-and-tombstone-source',
        'exact-id-history-recovery-confirmation', 'seed-restore-preserves-other-mounts',
        'older-file-default-cancel-and-independent-confirmations', 'validation-shell-keeps-workbench-mounted'
      ].map(entry => ({ entry, ok: true }))
      const valid = { verdict: 'PASS', browser: 'Chromium', executor: 'Playwright', nativeBoundary: 'mock IPC',
        ipcCalls: 25, cases, pageErrors: [], externalRequests: [] }
      const invalid = [
        { cases: cases.slice(1) }, { cases: [...cases.slice(1), cases[1]] },
        { cases: [{ entry: 'unknown', ok: true }, ...cases.slice(1)] },
        { cases: [{ ...cases[0], ok: false }, ...cases.slice(1)] },
        { verdict: 'FAIL' }, { pageErrors: ['error'] }, { externalRequests: ['https://example.invalid'] },
        { ipcCalls: 0 }, { executor: '' }
      ]
      const file = path.join(dir, 'browser-catalog-receipt.json')
      const [pass, ...refused] = parseReceipts(file, 'parseBrowserReceipt',
        [valid, ...invalid.map(change => ({ ...valid, ...change }))], 'catalog')
      expect(pass).toMatchObject({ verdict: 'PASS', cases: 8 })
      expect(refused).toEqual(invalid.map(() => null))
    })
  })

  it('只为器件库探测验证壳，HTTP 200 回退页不能代替入口，拒绝后保留借用服务', () => {
    const result = probe(`
      const runner = require('./tools/developer-cli/lib/runner.cjs')
      const assert = require('node:assert/strict')
      const server = require('node:http').createServer((req, res) => {
        if (req.url.endsWith('?raw')) {
          res.end('export default ' + JSON.stringify(require('node:fs').readFileSync('src/features/materials/application-service.ts', 'utf8')))
        } else if (req.url.endsWith('/workbench.html')) {
          res.end('<script src="/tools/part-number-routing/verify-browser-workbench-entry.ts"></script>')
        } else res.end('<html>Main</html>')
      })
      server.listen(0, '127.0.0.1', async () => {
        try {
          const base = 'http://127.0.0.1:' + server.address().port
          await assert.rejects(runner.probeBorrowedServer(base, true), { code: 'SERVER_NOT_READY' })
          const borrowed = await runner.probeBorrowedServer(base, false)
          borrowed.stop()
          assert.equal((await runner.httpGet(base)).statusCode, 200)
        } finally { server.close() }
      })`)
    expect(result.status, result.stderr).toBe(0)
  })

  it('实际消费的服务URL参与复用绑定，独立run目录只排除执行噪声', () => {
    const code = String.raw`const {inputFingerprint:f,buildStepEnv:e}=require('./tools/developer-cli/lib/step-result.cjs');
    const s={kind:'e2e',argv:['browser'],timeoutMs:1000};
    const a=f(s,'/run-a',e(s,'/run-a',{url:'http://127.0.0.1:5193'}));
    const b=f(s,'/run-b',e(s,'/run-b',{url:'http://127.0.0.1:5193'}));
    const c=f(s,'/run-b',e(s,'/run-b',{url:'http://127.0.0.1:5194'}));
    if(a!==b||a===c)throw Error('effective service input missing or run noise retained');`
    const result = probe(code)
    expect(result.status, result.stderr).toBe(0)
  })

  it('缺少依赖退出3并保留机器摘要，所选门禁不能变成PASS', () => {
    temporary(dir => {
      const code = `const runner=require('./tools/developer-cli/lib/runner.cjs');runner.missingDependencies=()=>['missing-test-dependency'];
      process.argv=[process.execPath,${JSON.stringify(cli)},'affected','--tests','tests/developer-cli/verify-cli.spec.ts','--out',${JSON.stringify(path.join(dir,'runs'))}];require(${JSON.stringify(cli)});`
      const result = probe(code)
      expect(result.status, result.stderr).toBe(3)
      const runs = path.join(dir,'runs')
      const summary = JSON.parse(readFileSync(path.join(runs,readdirSync(runs)[0],'summary.json'),'utf8'))
      expect(summary.verdict).toBe('BLOCKER')
      expect(summary.steps.some((step:{reasonCodes:string[]})=>step.reasonCodes.includes('MISSING_DEPENDENCIES'))).toBe(true)
      expect(summary.steps.some((step:{status:string})=>step.status==='PASSED')).toBe(false)
      // 真实依赖预检是可复核的环境事实，必须仍归 ENVIRONMENT_LIMITATION，防止过度纠正为全 UNRESOLVED
      const dep = summary.steps.find((step:{kind:string})=>step.kind==='lifecycle')!
      expect(dep.classification).toBe('ENVIRONMENT_LIMITATION')
    })
  })

  it('非法端口、超时和plan输出身份拒绝，不写越界文件', () => {
    for (const value of ['0', '-1', 'NaN', '65536']) {
      expect(command(['e2e', '--suite', 'routing', '--port', value, '--dry-run']).status).toBe(2)
    }
    expect(command(['fast', '--timeout', '-1', '--dry-run']).status).toBe(2)
    temporary(dir => {
      for (const step of [{type:'tests', mode:'fast', id:'../../escape'}, {type:'build', ignored:true}]) {
        const file = path.join(dir, 'plan.json')
        writeFileSync(file, JSON.stringify({steps:[step]}))
        expect(command(['closeout', '--plan', file, '--dry-run']).status).toBe(2)
      }
    })
  })

  it('单路径 browser receipt 按 entry 唯一识别：有效通过，FAIL/缺失/重复仍拒绝', () => {
    temporary(dir => {
      const file = path.join(dir, 'receipt.json')
      const valid = {
        browser: '155.0.4283.62',
        cases: [
          { entry: 'search', visible: '模糊搜索：共 4 条候选' },
          { entry: 'bom', visible: '共 4 行', export: { rows: [] } }
        ],
        verdict: 'PASS'
      }
      const invalid = [
        { verdict: 'FAIL', cases: [{ entry: 'x' }] },
        { verdict: 'PASS', cases: [] },
        { verdict: 'PASS', cases: [{ entry: 'x' }, { entry: 'x' }] },
        { verdict: 'PASS', cases: [{ visible: '缺少 entry' }] },
        { verdict: 'PASS', cases: [{ entry: '   ' }] },
        { cases: [{ entry: 'x' }] }
      ]
      const [parsed, ...rejected] = parseReceipts(file, 'parseBrowserReceipt', [valid, ...invalid])
      expect(parsed).toEqual({ cases: 2, verdict: 'PASS', browser: '155.0.4283.62' })
      invalid.forEach((doc, index) => expect(rejected[index], JSON.stringify(doc)).toBeNull())
    })
  })

  it('单路径 cold receipt 接受裸数组与 samples 包裹：3 个独立 PID 才通过，空/重复/缺失仍拒绝', () => {
    temporary(dir => {
      const file = path.join(dir, 'cold.json')
      const bare = [
        { pid: 101068, category: 'resistor', moduleInitializationMs: 11.9, firstRequestMs: 44.4, processUptimeMs: 85.1, candidates: 8 },
        { pid: 71344, category: 'resistor', moduleInitializationMs: 12.9, firstRequestMs: 27.8, processUptimeMs: 66.6, candidates: 8 },
        { pid: 47396, category: 'resistor', moduleInitializationMs: 11.2, firstRequestMs: 28.2, processUptimeMs: 65.1, candidates: 8 }
      ]

      const wrapped = {
        implementation: { 'src/data/part-number/module.ts': 'sha' },
        samples: [
          { pid: 73452, warm500MeanMs: 0.19, bom120Ms: 29.8 },
          { pid: 41204, warm500MeanMs: 0.21, bom120Ms: 32.2 },
          { pid: 102404, warm500MeanMs: 0.2, bom120Ms: 30.7 }
        ]
      }
      const invalid = [
        { samples: [] },
        { samples: [{ pid: 1 }, { pid: 1 }, { pid: 2 }] },
        { samples: [{ pid: 1 }, { pid: 2 }] },
        { samples: [{ pid: 1 }, { pid: 2 }, { pid: 0 }] },
        [1, 2, 3],
        null
      ]
      const [parsedBare, parsedWrapped, ...rejected] = parseReceipts(file, 'parseColdReceipt', [bare, wrapped, ...invalid])
      expect(parsedBare).toMatchObject({ processes: 3, distinctPids: 3, hasWarm: false, hasBom: false })
      expect(parsedWrapped).toMatchObject({ processes: 3, distinctPids: 3, hasWarm: true, hasBom: true })
      invalid.forEach((doc, index) => expect(rejected[index], JSON.stringify(doc)).toBeNull())
    })
  })

  it('真实子进程超时及spawn ENOENT保留环境事实', () => {
    temporary(dir => {
      const code = `const r=require('./tools/developer-cli/lib/runner.cjs');
      (async()=>{const a=await r.spawnStep({id:'timeout',argv:[process.execPath,'-e','setInterval(()=>{},1000)'],timeoutMs:100},{logDir:${JSON.stringify(dir)}});
      const b=await r.spawnStep({id:'missing',argv:['__missing_executable__'],timeoutMs:1000},{logDir:${JSON.stringify(dir)}});
      if(!a.timedOut||b.errorCode!=='ENOENT')throw Error(JSON.stringify({a,b}));})().catch(e=>{console.error(e);process.exitCode=1})`
      const result = probe(code)
      expect(result.status, result.stderr).toBe(0)
    })
  })

  // 真实执行路径反例：加载真实实现函数体（不复制分类分支生成期望），
  // 并用**真实可控子进程**产生的 runner result 喂给真实 finalizeStep。
  it('失败归因分离执行事实与成因：超时/未知码 UNRESOLVED，可复核码才 ENVIRONMENT_LIMITATION', () => {
    const code = String.raw`const {classifyFailure:c,environmentLimitationFor:e,PROVABLE_ENVIRONMENT_ERROR_CODES:w}=require('./tools/developer-cli/lib/step-result.cjs');
      const step={id:'x',kind:'lint'};
      const fail=[];
      if(c(step,{timedOut:true,errorCode:null})!=='UNRESOLVED')fail.push('timeout');
      for(const code2 of ['SPAWN_ERROR','EWEIRDCODE','EMFILE','E2BIG'])
        if(c(step,{timedOut:false,errorCode:code2})!=='UNRESOLVED')fail.push('unknown:'+code2);
      for(const code2 of ['ENOENT','EACCES','EPERM'])
        if(c(step,{timedOut:false,errorCode:code2})!=='ENVIRONMENT_LIMITATION')fail.push('provable:'+code2);
      if(c(step,{timedOut:false,errorCode:null})!=='UNRESOLVED')fail.push('nonzero');
      if(e(undefined)!==false||e('')!==false||e('SPAWN_ERROR')!==false)fail.push('envHelper');
      // 白名单必须排除端口/服务/来源绑定类与 SPAWN_ERROR 兜底
      for(const code2 of ['PORT_IN_USE','SERVICE_NOT_READY','SERVER_TREE_UNPROVEN','SERVER_NOT_READY','MISSING_RECEIPT'])
        if(w.has(code2))fail.push('whitelist-leak:'+code2);
      if(fail.length)throw Error(JSON.stringify(fail));`
    const result = probe(code)
    expect(result.status, result.stderr).toBe(0)
  })

  it('真实 spawn 错误按平台事实归类，独立未知码仍保留 UNRESOLVED', () => {
    temporary(dir => {
      const code = `const r=require('./tools/developer-cli/lib/runner.cjs'),{finalizeStep}=require('./tools/developer-cli/lib/step-result.cjs');
      (async()=>{
        const step={id:'probe',kind:'lint',argv:['x'],timeoutMs:100,jsonReceipt:null,compareArgv:null};
        const t=await r.spawnStep({id:'t',argv:[process.execPath,'-e','setInterval(()=>{},1000)'],timeoutMs:120},{logDir:${JSON.stringify(dir)}});
        const m=await r.spawnStep({id:'m',argv:['__missing_executable__'],timeoutMs:2000},{logDir:${JSON.stringify(dir)}});
        const fail=[];
        // 真实超时：事实保留，成因 UNRESOLVED
        const a=finalizeStep(step,t,${JSON.stringify(dir)},null);
        if(a.status!=='BLOCKER'||a.blocking!==true||a.timedOut!==true)fail.push('timeout-facts:'+JSON.stringify(a));
        if(a.classification!=='UNRESOLVED')fail.push('timeout-class:'+a.classification);
        if(!a.reasonCodes.includes('TIMEOUT'))fail.push('timeout-reason');
        // 真实 ENOENT：可复核为环境限制
        const b=finalizeStep(step,m,${JSON.stringify(dir)},null);
        if(b.status!=='BLOCKER'||b.errorCode!=='ENOENT')fail.push('enoent-facts:'+JSON.stringify(b));
        if(b.classification!=='ENVIRONMENT_LIMITATION')fail.push('enoent-class:'+b.classification);
        if(!b.reasonCodes.includes('ENOENT'))fail.push('enoent-reason');
        // Use Node's observed OS error as the oracle, not the Windows result on POSIX.
        const raw=require('node:child_process').spawnSync('package.json',[],{shell:false}).error;
        const u=await r.spawnStep({id:'u',argv:['package.json'],timeoutMs:2000},{logDir:${JSON.stringify(dir)}});
        if(!raw?.code||u.errorCode!==raw.code)fail.push('spawn-code:'+JSON.stringify({raw:raw?.code,runner:u.errorCode}));
        const c=finalizeStep(step,u,${JSON.stringify(dir)},null);
        if(c.status!=='BLOCKER'||c.blocking!==true||c.errorCode!==u.errorCode)fail.push('spawn-facts:'+JSON.stringify(c));
        const knownOsErrors=['ENOENT','EACCES','EPERM'];
        const expected=knownOsErrors.includes(raw?.code)?'ENVIRONMENT_LIMITATION':'UNRESOLVED';
        if(c.classification!==expected)fail.push('spawn-class:'+c.classification);
        if(!c.reasonCodes.includes(raw?.code))fail.push('spawn-reason:'+JSON.stringify(c.reasonCodes));
        // Exercise the unknown-code branch on every runner, without depending on OS lookup.
        const unknown='EUNCLASSIFIED_TEST';
        const d=finalizeStep(step,{...u,errorCode:unknown},${JSON.stringify(dir)},null);
        if(d.status!=='BLOCKER'||d.blocking!==true||d.errorCode!==unknown||d.classification!=='UNRESOLVED'
          ||!d.reasonCodes.includes(unknown))fail.push('unknown-code:'+JSON.stringify(d));
        console.log(JSON.stringify({platform:process.platform,code:raw?.code,errno:raw?.errno,classification:c.classification}));
        if(fail.length)throw Error(JSON.stringify(fail));
      })().catch(e=>{console.error(e);process.exitCode=1})`
      const result = probe(code)
      expect(result.status, result.stderr).toBe(0)
      // Preserve the observed errno in each platform's integration log.
      console.info('closeout-spawn-errno', result.stdout.trim())
    })
  })

  it('泛 lifecycle BlockerError 即使带 OS 同名码也不能伪造 spawn 来源', () => {
    for (const [blocker, expected] of [
      ['PORT_IN_USE', 'UNRESOLVED'],
      ['SERVICE_NOT_READY', 'UNRESOLVED'],
      ['SERVER_TREE_UNPROVEN', 'UNRESOLVED'],
      ['ENOENT', 'UNRESOLVED'],
      ['EACCES', 'UNRESOLVED'],
      ['EPERM', 'UNRESOLVED']
    ] as const) {
      temporary(dir => {
        const code = `const runner=require('./tools/developer-cli/lib/runner.cjs'),fs=require('node:fs'),path=require('node:path');
          runner.spawnStep=async()=>{throw new runner.BlockerError(${JSON.stringify(blocker)},'probe')};
          process.argv=[process.execPath,${JSON.stringify(cli)},'affected','--tests','tests/developer-cli/verify-cli.spec.ts','--out',${JSON.stringify(path.join(dir, 'runs'))}];
          require(${JSON.stringify(cli)});`
        const result = probe(code)
        expect(result.status, result.stderr).toBe(3)
        const runs = path.join(dir, 'runs')
        const summary = JSON.parse(readFileSync(path.join(runs, readdirSync(runs)[0], 'summary.json'), 'utf8'))
        const life = summary.steps.find((s: { kind: string }) => s.kind === 'lifecycle')!
        // 阻断与原非零退出不变
        expect(life.status).toBe('BLOCKER')
        expect(life.blocking).toBe(true)
        expect(life.reasonCodes).toContain(blocker)
        expect(life.classification).toBe(expected)
        expect(summary.steps.some((s: { status: string }) => s.status === 'PASSED')).toBe(false)
      })
    }
  }, 60000)

  it('复用必须核对真实receipt，缺失时重新执行并保存新证据', () => {
    temporary(dir => {
      const plan = path.join(dir, 'plan.json')
      const phase = path.basename(dir)
      writeFileSync(plan, JSON.stringify({phase,steps:[{id:'contract',type:'tests',tests:['tests/domain/part-number/categories/resistor-category-module.spec.ts']}]}))
      const runs = path.join(dir,'first')
      expect(command(['closeout','--plan',plan,'--out',runs]).status).toBe(0)
      const entries = readdirSync(runs).map(name => ({file:path.join(runs,name,'summary.json'),doc:JSON.parse(readFileSync(path.join(runs,name,'summary.json'),'utf8'))}))
      const source = entries.filter(e => e.doc.phase===phase).sort((a,b)=>a.doc.timing.startedAt.localeCompare(b.doc.timing.startedAt)).at(-1)!
      const receipt = source.doc.steps[0].artifactFiles.find((a:{path:string})=>a.path.endsWith('.json'))
      rmSync(receipt.path)
      const result = command(['closeout','--plan',plan,'--reuse',source.file,'--out',path.join(dir,'second')])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).not.toContain('REUSED tests/')
      // 两个run都位于本测试独占目录，由temporary最终清理。
    })
  }, 60000)
})
