/**
 * 开发者 CLI（`pnpm verify`）黑盒契约测试。
 *
 * 只通过子进程驱动 CLI 并断言真实退出码/stdout/磁盘副作用；不导入内部实现，
 * 不替代任何业务 oracle。行为规格：docs/architecture.md#test-gates。
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const APP_ROOT = process.cwd()
const CLI = path.join(APP_ROOT, 'tools', 'developer-cli', 'verify.cjs')
const AGENT_DIR = path.join(APP_ROOT, '.agent')

function runCli(args: string[]) {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: APP_ROOT, encoding: 'utf8' })
  return { code: res.status, stdout: res.stdout || '', stderr: res.stderr || '' }
}

let helpOutput: Readonly<ReturnType<typeof runCli>> | undefined
function help() {
  return helpOutput ??= Object.freeze(runCli(['--help']))
}

function withTempPlan(steps: unknown[], fn: (rel: string) => void) {
  mkdirSync(AGENT_DIR, { recursive: true })
  const dir = mkdtempSync(path.join(AGENT_DIR, 'cli-test-'))
  const plan = path.join(dir, 'plan.json')
  writeFileSync(plan, JSON.stringify({ phase: 'T', steps }))
  try {
    fn(path.relative(APP_ROOT, plan))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('verify CLI 参数与 dry-run（无子进程/磁盘产物）', () => {
  it('--help 退出 0 并列出当前 profile', () => {
    const res = help()
    expect(res.code).toBe(0)
    for (const p of ['fast', 'affected', 'e2e', 'closeout'])
      expect(res.stdout).toContain(p)
  })

  it('未知 profile 退出 2', () => {
    expect(runCli(['bogus']).code).toBe(2)
  })

  it('workbench 在 help、e2e 和 closeout 中展开同一正式脚本', () => {
    expect(help().stdout).toContain('workbench')
    const e2e = runCli(['e2e', '--suite', 'workbench', '--dry-run'])
    expect(e2e.code).toBe(0)
    expect(e2e.stdout).toContain('"--project","workbench"')
    withTempPlan([{ type: 'e2e', suite: ['workbench'] }], (rel) => {
      const closeout = runCli(['closeout', '--dry-run', '--plan', rel])
      expect(closeout.code).toBe(0)
      expect(closeout.stdout).toContain('"--project","workbench"')
    })
  })

  it('catalog 在 help、e2e 和 closeout 中展开本地器件库维护页脚本并支持联合调度', () => {
    expect(help().stdout).toContain('catalog')
    const solo = runCli(['e2e', '--suite', 'catalog', '--dry-run'])
    expect(solo.code).toBe(0)
    expect(solo.stdout).toContain('"--project","catalog"')
    const combined = runCli(['e2e', '--suite', 'routing,workbench,catalog', '--dry-run'])
    expect(combined.code).toBe(0)
    expect(combined.stdout).toContain('"--project","routing"')
    expect(combined.stdout).toContain('"--project","workbench"')
    expect(combined.stdout).toContain('"--project","catalog"')
    withTempPlan([{ type: 'e2e', suite: ['catalog'] }], (rel) => {
      const closeout = runCli(['closeout', '--dry-run', '--plan', rel])
      expect(closeout.code).toBe(0)
      expect(closeout.stdout).toContain('"--project","catalog"')
    })
  })

  it('品类 E2E 合并到 routing，退役名在 e2e/closeout 拒绝，cold 入口保留', () => {
    const active = runCli(['e2e', '--suite', 'routing,workbench', '--dry-run'])
    expect(active.code).toBe(0)
    expect(active.stdout).toContain('"--project","routing"')
    expect(active.stdout).toContain('"--project","workbench"')
    for (const suite of ['mlcc', 'inductor', 'resistor']) {
      expect(runCli(['e2e', '--suite', suite, '--dry-run']).code).toBe(2)
      withTempPlan([{ type: 'e2e', suite }], (rel) => {
        expect(runCli(['closeout', '--dry-run', '--plan', rel]).code).toBe(2)
      })
    }
    for (const suite of ['routing', 'inductor', 'resistor']) {
      withTempPlan([{ type: 'cold', suite }], (rel) => {
        const cold = runCli(['closeout', '--dry-run', '--plan', rel])
        expect(cold.code).toBe(0)
        expect(cold.stdout).toContain('process-cold.cjs')
      })
    }
  })

  it('affected rejects an explicitly requested private evidence test without disguising it as a public pass', () => {
    const result = runCli(['affected', '--tests', 'tests/part-number/series-import/series-import-parser-corpus.private.spec.ts', '--dry-run'])
    expect(result.code).toBe(2)
    expect(result.stderr + result.stdout).toContain('pnpm test:private')
    for (const selected of ['tests/e2e', 'tests/e2e/routing.e2e.js']) {
      const browser = runCli(['affected', '--tests', selected, '--dry-run'])
      expect(browser.code).toBe(2)
      expect(browser.stderr + browser.stdout).toContain('pnpm exec playwright test')
    }
  })

  it('affected 缺 --tests 退出 2；未知路径退出 2', () => {
    expect(runCli(['affected']).code).toBe(2)
    expect(runCli(['affected', '--tests', 'tests/part-number/__nope__.spec.ts']).code).toBe(2)
  })

  it('profile 不支持的参数退出 2；e2e --server 与 --port 互斥退出 2', () => {
    expect(runCli(['fast', '--tests', 'x']).code).toBe(2)
    expect(
      runCli(['e2e', '--suite', 'routing', '--server', 'http://127.0.0.1:1', '--port', '5193']).code
    ).toBe(2)
  })

  it('未知 suite / 缺 plan / plan 未知 step 退出 2', () => {
    expect(runCli(['e2e', '--suite', 'nope']).code).toBe(2)
    expect(runCli(['closeout']).code).toBe(2)
    withTempPlan([{ type: 'shell', cmd: 'rm -rf /' }], (rel) => {
      expect(runCli(['closeout', '--dry-run', '--plan', rel]).code).toBe(2)
    })
  })

  it('fast --dry-run 退出 0、打印实际 argv，且不创建运行目录', () => {
    const verifyDir = path.join(APP_ROOT, '.agent', 'verify')
    const before = existsSync(verifyDir) ? new Set(readdirSync(verifyDir)) : new Set<string>()
    const res = runCli(['fast', '--dry-run'])
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('DRY-RUN')
    expect(res.stdout).toContain('argv:')
    expect(res.stdout).toContain('vitest.mjs')
    if (existsSync(verifyDir)) {
      for (const entry of readdirSync(verifyDir)) {
        expect(before.has(entry), `dry-run 不应创建 run 目录：${entry}`).toBe(true)
      }
    }
  })

  it('rejects the retired governance profile', () => {
    expect(runCli(['governance', '--dry-run', '--suite', 'quick']).code).toBe(2)
  })

  it('closeout --dry-run 展开 diff 为 worktree+cached，且登记 e2e suite', () => {
    withTempPlan([{ type: 'diff' }, { type: 'e2e', suite: ['routing'] }], (rel) => {
      const res = runCli(['closeout', '--dry-run', '--plan', rel])
      expect(res.code).toBe(0)
      expect(res.stdout).toContain('git')
      expect(res.stdout).toContain('--cached')
      expect(res.stdout).toContain('"--project","routing"')
    })
  })

  // 真实执行路径反例（公开 CLI 黑盒）：真实子进程 + 真实超时。
  // 走既有公开 --timeout 入口，不为测试开后门；隔离输出到本测试独占目录。
  it('真实超时归 UNRESOLVED：维持 BLOCKER/阻断/退出码，且不产生任何 PASSED step', () => {
    mkdirSync(AGENT_DIR, { recursive: true })
    const dir = mkdtempSync(path.join(AGENT_DIR, 'cli-timeout-'))
    try {
      const out = path.join(dir, 'runs')
      const res = runCli([
        'affected',
        '--tests',
        'tests/developer-cli/verify-cli.spec.ts',
        '--out',
        out,
        '--timeout',
        '0.001'
      ])
      expect(res.code).toBe(3)
      const runs = readdirSync(out)
      expect(runs.length).toBe(1)
      const summary = JSON.parse(readFileSync(path.join(out, runs[0], 'summary.json'), 'utf8'))
      const step = summary.steps[0]
      // 执行事实不变
      expect(step.status).toBe('BLOCKER')
      expect(step.blocking).toBe(true)
      expect(step.timedOut).toBe(true)
      expect(step.reasonCodes).toContain('TIMEOUT')
      expect(step.exitCode).not.toBe(0)
      // 唯一批准的变化：成因未证实，不再自动归环境限制
      expect(step.classification).toBe('UNRESOLVED')
      // 超时绝不降级为通过
      expect(summary.steps.some((s: { status: string }) => s.status === 'PASSED')).toBe(false)
      expect(summary.verdict).not.toBe('PASS')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('缺 receipt 时解析不报 PASS（parseVitestJson/parseBrowserReceipt 对缺失返回 null）', () => {
    const probe = [
      "const r = require('./tools/developer-cli/lib/report.cjs')",
      "const ok = r.parseVitestJson('__no_such__.json') === null && r.parseBrowserReceipt('__no_such__.json') === null && r.parseColdReceipt('__no_such__.json') === null",
      'process.exit(ok ? 0 : 1)'
    ].join(';')
    const res = spawnSync(process.execPath, ['-e', probe], { cwd: APP_ROOT, encoding: 'utf8' })
    expect(res.status, res.stderr).toBe(0)
  })
})

// ═══════════════════════════════════════════
// Vitest receipt 适配：真实 reporter 与 fail-closed 结构反例
// ═══════════════════════════════════════════

const requireLib = createRequire(import.meta.url)
const reportLib = requireLib(
  path.join(APP_ROOT, 'tools', 'developer-cli', 'lib', 'report.cjs')
) as {
  parseVitestJson: (
    file: string | null
  ) => null | { total: number; passed: number; failed: number; skipped: number; files: number }
}
const stepResultLib = requireLib(
  path.join(APP_ROOT, 'tools', 'developer-cli', 'lib', 'step-result.cjs')
) as {
  inputFingerprint: (step: unknown, runDir: string, env: NodeJS.ProcessEnv) => string
  finalizeStep: (
    step: unknown,
    result: unknown,
    runDir: string,
    fingerprint: string | null
  ) => {
    status: string
    blocking: boolean
    classification: string | null
    reasonCodes: string[]
    receipt: { vitest: unknown } | null
  }
}

/** 同一 step/runDir 下，smoke/full 模式必须进入输入指纹，避免 resume 混淆。 */
describe('输入指纹记录 cold 模式', () => {
  it('TAURI_VERIFY_SMOKE=1 与 =0 的 inputFingerprint 不同', () => {
    const step = { argv: ['node', 'verify-process-cold.cjs', 'resistor'], timeoutMs: 60_000 }
    const runDir = path.join(AGENT_DIR, 'fingerprint-mode')
    const smoke = stepResultLib.inputFingerprint(step, runDir, {
      ...process.env,
      TAURI_VERIFY_SMOKE: '1'
    })
    const full = stepResultLib.inputFingerprint(step, runDir, {
      ...process.env,
      TAURI_VERIFY_SMOKE: '0'
    })
    expect(smoke).not.toBe(full)
  })
})

/** 用真实受支持 reporter 采集一份 receipt（filter 匹配不到时全部 skipped）。 */
function realVitestReceipt(filter: string): string {
  mkdirSync(AGENT_DIR, { recursive: true })
  const dir = mkdtempSync(path.join(AGENT_DIR, 'vitest-receipt-'))
  const out = path.join(dir, 'receipt.json')
  const res = spawnSync(
    process.execPath,
    [
      path.join(APP_ROOT, 'node_modules', 'vitest', 'vitest.mjs'),
      'run',
      'tests/developer-cli/receipt-sample.spec.ts',
      '-t',
      filter,
      // 嵌套的 reporter 样本不写入外层 Vitest 的文件调度缓存。
      '--no-cache',
      '--reporter=json',
      '--outputFile=' + out,
      '--maxWorkers=1',
      '--minWorkers=1'
    ],
    { cwd: APP_ROOT, encoding: 'utf8' }
  )
  expect(res.status, res.stderr).toBe(0)
  return out
}

function withReceiptDoc(doc: unknown, run: (file: string) => void): void {
  mkdirSync(AGENT_DIR, { recursive: true })
  const dir = mkdtempSync(path.join(AGENT_DIR, 'receipt-doc-'))
  const file = path.join(dir, 'receipt.json')
  writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc))
  try {
    run(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function finalizeReceipt(file: string) {
  return stepResultLib.finalizeStep(
    {
      id: 'receipt',
      kind: 'tests',
      suite: null,
      argv: ['vitest'],
      timeoutMs: 1000,
      jsonReceipt: file
    },
    { exitCode: 0, logPath: null },
    path.dirname(file),
    null
  )
}

describe('Vitest receipt 适配（真实 reporter，不采信 skipped 记账）', () => {
  it('真实 reporter 按 assertion 状态精确拆分 passed 与 skipped', () => {
    const file = realVitestReceipt('receipt selected')
    try {
      const doc = JSON.parse(readFileSync(file, 'utf8'))
      // Vitest 3 顶层 passed 仅计实际通过，未选中的跳过项计入 numPendingTests
      expect(doc.numPassedTests).toBe(1)
      expect(doc.numPendingTests).toBe(doc.numTotalTests - 1)
      const parsed = reportLib.parseVitestJson(file)
      expect(parsed).not.toBeNull()
      expect(parsed!.total).toBe(doc.numTotalTests)
      expect(parsed!.passed).toBe(1)
      expect(parsed!.failed).toBe(0)
      expect(parsed!.skipped).toBe(doc.numTotalTests - 1)
      expect(parsed!.files).toBe(1)
    } finally {
      rmSync(path.dirname(file), { recursive: true, force: true })
    }
  }, 60000)

  it('全跳过 receipt 不算执行证据：finalizeStep 阻断且不报 PASS', () => {
    const file = realVitestReceipt('__no_such_test_case__')
    try {
      const parsed = reportLib.parseVitestJson(file)
      expect(parsed).not.toBeNull()
      expect(parsed!.passed).toBe(0)
      expect(parsed!.skipped).toBe(parsed!.total)
      const item = finalizeReceipt(file)
      expect(item.status).toBe('BLOCKER')
      expect(item.blocking).toBe(true)
      expect(item.classification).toBe('DEFERRED_GATE')
      expect(item.reasonCodes).toContain('NO_EXECUTED_TESTS')
      expect(item.receipt?.vitest).toEqual(parsed)
    } finally {
      rmSync(path.dirname(file), { recursive: true, force: true })
    }
  }, 60000)

  it('损坏/未知状态/重复记录/结构矛盾 receipt 一律 fail-closed', () => {
    const valid = {
      numTotalTestSuites: 1,
      numPassedTestSuites: 1,
      numFailedTestSuites: 0,
      numPendingTestSuites: 0,
      numTotalTests: 1,
      numPassedTests: 1,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      success: true,
      testResults: [
        {
          name: 'a.spec.ts',
          status: 'passed',
          assertionResults: [{ status: 'passed', title: 'x' }]
        }
      ]
    }
    withReceiptDoc(valid, (file) => {
      expect(reportLib.parseVitestJson(file)).toEqual({
        total: 1,
        passed: 1,
        failed: 0,
        skipped: 0,
        files: 1
      })
    })
    const rejected: Array<[string, unknown]> = [
      ['非 JSON', '{not json'],
      ['缺 testResults', {}],
      ['缺计数但有通过 assertion', { ...valid, numTotalTests: undefined }],
      ['截断 assertion 列表', { ...valid, numTotalTests: 2, numPassedTests: 2 }],
      ['负数总测试数', { ...valid, numTotalTests: -1 }],

      [
        '未完成 assertion',
        {
          ...valid,
          testResults: [
            {
              name: 'a.spec.ts',
              status: 'passed',
              assertionResults: [{ status: 'pending', title: 'x' }]
            }
          ]
        }
      ],
      [
        '失败汇总不能变 PASS',
        { ...valid, success: false, numFailedTestSuites: 1, numPassedTestSuites: 0 }
      ],
      [
        '未知 suite 状态',
        {
          ...valid,
          testResults: [
            {
              name: 'a.spec.ts',
              status: 'unknown',
              assertionResults: [{ status: 'passed', title: 'x' }]
            }
          ]
        }
      ],
      ['空 testResults', { testResults: [] }],
      [
        '未知 assertion 状态',
        {
          testResults: [
            {
              name: 'a.spec.ts',
              status: 'passed',
              assertionResults: [{ status: 'weird', title: 'x' }]
            }
          ]
        }
      ],
      [
        '文件记录重复',
        {
          numTotalTestSuites: 2,
          numPassedTestSuites: 2,
          numTotalTests: 2,
          numPassedTests: 2,
          testResults: [
            {
              name: 'a.spec.ts',
              status: 'passed',
              assertionResults: [{ status: 'passed', title: 'x' }]
            },
            {
              name: 'a.spec.ts',
              status: 'passed',
              assertionResults: [{ status: 'passed', title: 'y' }]
            }
          ]
        }
      ],
      [
        '同文件用例身份重复',
        {
          numTotalTests: 2,
          numPassedTests: 2,
          testResults: [
            {
              name: 'a.spec.ts',
              status: 'passed',
              assertionResults: [
                { status: 'passed', title: 'x' },
                { status: 'passed', title: 'x' }
              ]
            }
          ]
        }
      ],
      [
        '套件 failed 但无失败 assertion',
        {
          success: false,
          numFailedTestSuites: 1,
          numPassedTestSuites: 0,
          testResults: [
            {
              name: 'a.spec.ts',
              status: 'failed',
              message: 'setup',
              assertionResults: [{ status: 'passed', title: 'x' }]
            }
          ]
        }
      ],
      [
        '顶层失败数与 assertion 矛盾',
        {
          numFailedTests: 2,
          testResults: [
            {
              name: 'a.spec.ts',
              status: 'passed',
              assertionResults: [{ status: 'passed', title: 'x' }]
            }
          ]
        }
      ]
    ]
    for (const [label, doc] of rejected) {
      const input =
        typeof doc === 'object' && doc !== null && Object.keys(doc).length > 0
          ? { ...valid, ...doc }
          : doc
      withReceiptDoc(input, (file) => {
        expect(reportLib.parseVitestJson(file), label).toBeNull()
        const item = finalizeReceipt(file)
        expect(item.status, label).toBe('BLOCKER')
        expect(item.reasonCodes, label).toContain('MISSING_RECEIPT')
      })
    }
  })

  it('原工具退出 0 但 receipt 有失败时阻断为 TEST_FAILURES', () => {
    const doc = {
      numTotalTestSuites: 1,
      numPassedTestSuites: 0,
      numFailedTestSuites: 1,
      numPendingTestSuites: 0,
      numPassedTests: 1,
      numPendingTests: 0,
      numTodoTests: 0,
      success: false,
      numTotalTests: 2,
      numFailedTests: 1,
      testResults: [
        {
          name: 'a.spec.ts',
          status: 'failed',
          assertionResults: [
            { status: 'passed', title: 'ok', fullName: 'suite ok' },
            { status: 'failed', title: 'bad', fullName: 'suite bad' }
          ]
        }
      ]
    }
    withReceiptDoc(doc, (file) => {
      expect(reportLib.parseVitestJson(file)).toEqual({
        total: 2,
        passed: 1,
        failed: 1,
        skipped: 0,
        files: 1
      })
      const item = finalizeReceipt(file)
      expect(item.status).toBe('BLOCKER')
      expect(item.reasonCodes).toContain('TEST_FAILURES')
    })
  })
})
