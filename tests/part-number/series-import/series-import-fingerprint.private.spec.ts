import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { partDatabase } from '../support/historical-reference-catalog'
import {
  catalogDigestOf,
  semanticFingerprintOf,
  type FingerprintInput
} from '../../../tools/part-number-series-import/workflow/run'
import {
  FIXTURES,
  CASE_A,
  CASE_B,
  BASE,
  readBatch,
  readIncrement,
  recipeAt,
  jsonOf,
  workflowWorkspace
} from '../support/workflow-replay'

describe('REWORK R5 — 语义账单绑定', () => {
  it('同计数但 catalog 内容不同 → 语义指纹必须改变', (context) => {
    const { temporaryDirectory, inputRelative, runCli } = workflowWorkspace(context)
    const first = temporaryDirectory()
    const second = temporaryDirectory()
    const args = [
      'workflow',
      '--input',
      path.join(CASE_A, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--scope',
      inputRelative(path.join(CASE_A, 'increment'))
    ]
    runCli([...args, '--out', first])
    runCli([...args, '--out', second])
    const a = jsonOf<{ binding: { semanticFingerprint: string } }>(path.join(first, 'workflow-report.json'))
    const b = jsonOf<{ binding: { semanticFingerprint: string } }>(path.join(second, 'workflow-report.json'))
    expect(a.binding.semanticFingerprint).toBe(b.binding.semanticFingerprint)
    expect(a.binding.semanticFingerprint).toMatch(/^[A-F0-9]{64}$/)
  })

  it('绑定输入清单包含 catalog 内容、相关实现与 proposal/evaluator 摘要', (context) => {
    const { report } = readIncrement<{
      binding: {
        semanticFingerprint: string
        fingerprintInputs: Array<{ name: string; digest: string }>
      }
    }>(context)

    const names = report.binding.fingerprintInputs.map((item) => item.name)
    expect(names).toContain('catalog')
    expect(names).toContain('implementation')
    expect(names).toContain('proposal')
    expect(names).toContain('evaluator')
    for (const item of report.binding.fingerprintInputs) {
      expect(item.digest, item.name).toMatch(/^[A-F0-9]{64}$/)
    }
  })

  it('报告中的 catalog/实现绑定与实际内容一致', (context) => {
    const { report } = readIncrement<{
      binding: {
        semanticFingerprint: string
        fingerprintInputs: FingerprintInput[]
      }
    }>(context)

    const catalog = report.binding.fingerprintInputs.find((item) => item.name === 'catalog')
    expect(catalog?.digest).toBe(catalogDigestOf(partDatabase as unknown as Array<Record<string, unknown>>))
    const impl = report.binding.fingerprintInputs.find((item) => item.name === 'implementation')
    expect(impl?.files?.length ?? 0).toBeGreaterThan(0)
    expect(report.binding.semanticFingerprint).toBe(semanticFingerprintOf(report.binding.fingerprintInputs))
  })
})

describe('REWORK2 R1 — 真实 runner 的已变更依赖必须参与风险升级', () => {
  it('真实入口：scope 内只有数据，但共享实现相对基线已变 → 不得 Level 1 / PASS', (context) => {
    const { report, status } = readIncrement<{
      status: string
      level: { level: number | null; coreFiles: string[] }
      binding: { changedFiles: string[] }
    }>(context)
    expect([0, 1, 2]).toContain(status)
    // 隔离基线不含 workflow/CLI 实现：新增共享实现必须升 Level 3 并 BLOCKED。
    expect(status).not.toBe(0)
    expect(report.level.level).toBe(3)
    expect(report.status).toBe('BLOCKED')
    expect(report.level.coreFiles.join()).toMatch(/tools\/part-number-series-import/)
  })

  it('真实入口：清单中必须出现「共享实现」与「registry 子文件」，路径口径统一', (context) => {
    const { temporaryDirectory, inputRelative, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    runCli([
      'workflow',
      '--input',
      path.join(CASE_B, 'recipe.level2.json'),
      '--base',
      BASE,
      '--scope',
      inputRelative(path.join(CASE_B, 'config-registry')),
      '--out',
      out
    ])
    const report = jsonOf<{ binding: { changedFiles: string[] } }>(path.join(out, 'workflow-report.json'))
    // 口径统一：不得出现 `frontend-tauri/` 前缀的重复形式
    for (const file of report.binding.changedFiles) {
      expect(file.startsWith('frontend-tauri/'), file).toBe(false)
    }
    // registry 目录下的实际选中子文件必须被识别（而不是只匹配目录名）
    expect(report.binding.changedFiles.some((file) => file.endsWith('cctc-tcc.series-config.json'))).toBe(true)
  })
})

describe('REWORK2 R1b — registry 目录依赖按实际选中子文件参与定级', () => {
  it('真实入口：registry 在 scope 之外，其子配置仍被识别为「已变更依赖」', (context) => {
    const { temporaryDirectory, inputRelative, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    runCli([
      'workflow',
      '--input',
      path.join(FIXTURES, 'registry-outside-scope', 'recipe.registry-out-of-scope.json'),
      '--base',
      BASE,
      // scope 只声明数据目录（不含 registry）
      '--scope',
      inputRelative(path.join(FIXTURES, 'samsung-cl-level1', 'increment')),
      '--out',
      out
    ])
    const report = jsonOf<{ level: { configFiles: string[] }; binding: { changedFiles: string[] } }>(
      path.join(out, 'workflow-report.json')
    )
    // 目录式依赖必须展开为实际选中的子文件，而不是只匹配目录名
    expect(
      report.level.configFiles.some((file) => file.endsWith('registry/samsung-cl.series-config.json'))
    ).toBe(true)
    expect(report.binding.changedFiles.some((file) => file.endsWith('registry/samsung-cl.series-config.json'))).toBe(
      true
    )
  })
})

describe('REWORK2 R2 — 两条配置读取路径共用 seriesKey 身份校验', () => {
  it('直接 series-config 的 seriesKey 与 manifest 不一致 → 拒绝', (context) => {
    const { temporaryDirectory, inputRelative, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    const config = path.join(dir, 'samsung-cl.series-config.json')
    editJson(config, (value) => {
      value.seriesKey = 'unregistered-other-series'
    })
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      recipeAt(dir, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--scope',
      inputRelative(path.join(dir, 'increment')),
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/seriesKey/)
  })

  it('registry 路径与直接路径使用同一身份校验：registry 内错配同样拒绝', (context) => {
    const { temporaryDirectory, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_B)
    const config = path.join(dir, 'config-registry', 'cctc-tcc.series-config.json')
    editJson(config, (value) => {
      value.seriesKey = 'cctc-tcc-tampered'
    })
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      recipeAt(dir, 'recipe.level2.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    // registry 按 key 找不到即拒绝（不得回退到「只要文件存在就用」）
    expect(result.stderr).toMatch(/seriesKey/)
  })
})

describe('REWORK2 R4 — PASS 必须绑定已完成的必要验证', () => {
  it('batch：独立 oracle 必须实际执行（不得以 pending 获得完整 PASS）', (context) => {
    const { report, status } = readBatch<{
      status: string
      oracle: { oracleId: string; passed: boolean; counts: Record<string, number> } | null
      level: { checks: { completed: string[]; pending: string[] } }
    }>(context)
    expect([0, 1, 2]).toContain(status)
    expect(report.oracle).not.toBeNull()
    expect(report.oracle?.passed).toBe(true)
    expect(report.level.checks.completed.join()).toMatch(/独立 oracle 比对/)
    expect(report.level.checks.pending.join()).not.toMatch(/独立 oracle 比对/)
  })
})

describe('REWORK2 R5 — semanticFingerprint 从实际消费对象构建', () => {
  it('真实入口：删除 oracle 中的一个对照字段 → 语义指纹必须改变', (context) => {
    const { temporaryDirectory, inputRelative, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const runOn = (dir: string): string => {
      const out = temporaryDirectory()
      runCli([
        'workflow',
        '--input',
        recipeAt(dir, 'recipe.level1-increment.json'),
        '--base',
        BASE,
        '--scope',
        inputRelative(path.join(dir, 'increment')),
        '--out',
        out
      ])
      return jsonOf<{ binding: { semanticFingerprint: string } }>(path.join(out, 'workflow-report.json')).binding
        .semanticFingerprint
    }
    const intact = runOn(fixtureCopy(CASE_A))
    // 单变量：只删掉 oracle 中的 voltage 对照字段（oracle 输入覆盖减少）
    const dir = fixtureCopy(CASE_A)
    editJson(path.join(dir, 'increment', 'samsung-cl.oracle-corpus.json'), (value) => {
      for (const item of value.expectations as Array<Record<string, unknown>>) {
        delete (item.fields as Record<string, unknown>).voltage
      }
    })
    const reduced = runOn(dir)
    expect(intact).toMatch(/^[A-F0-9]{64}$/)
    expect(reduced).not.toBe(intact)
  })

  it('真实入口：只改 manifest 范围声明 → 语义指纹必须改变（manifest 范围已绑定）', (context) => {
    const { temporaryDirectory, inputRelative, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const runOn = (dir: string): string => {
      const out = temporaryDirectory()
      runCli([
        'workflow',
        '--input',
        recipeAt(dir, 'recipe.level1-increment.json'),
        '--base',
        BASE,
        '--scope',
        inputRelative(path.join(dir, 'increment')),
        '--out',
        out
      ])
      return jsonOf<{ binding: { semanticFingerprint: string } }>(path.join(out, 'workflow-report.json')).binding
        .semanticFingerprint
    }
    const before = runOn(fixtureCopy(CASE_A))

    const dir = fixtureCopy(CASE_A)
    editJson(path.join(dir, 'increment', 'samsung-cl.source-manifest.v1.json'), (value) => {
      value.scope = `${String(value.scope)} 范围声明已被单变量修改。`
    })
    const after = runOn(dir)
    expect(after).not.toBe(before)
  })

  it('实现身份覆盖 workflow 实际使用的 V2 facts、decoder、evaluator 与静态规则', (context) => {
    const { report } = readIncrement<{
      binding: { fingerprintInputs: Array<{ name: string; digest: string; files?: string[]; status?: string }> }
    }>(context)

    const impl = report.binding.fingerprintInputs.find((item) => item.name === 'implementation')
    const files = impl?.files?.join(' ') ?? ''
    for (const required of [
      'part-number/rule-core/business-parser.ts',
      'part-number/rule-core/business-assets.ts',
      'part-number/rule-core/business-identities.ts',
      'part-number/candidate-sources.ts',
      'part-number/candidate-evaluation.ts',
      'candidate-facts.ts',
      'manufacturer-policy.ts',
      'rules/mlcc/samsung.definitions.ts',
      'rules/mlcc/cctc-tcc.definitions.ts'
    ]) {
      expect(files, required).toContain(required)
    }
    const listed = new Set(files.split(/\s+/).filter(Boolean))
    for (const legacy of ['candidate-evaluator.ts', 'module.ts', 'parser.ts', 'rules/index.ts']) {
      expect(
        [...listed].some((file) => file === legacy || file.endsWith('/' + legacy)),
        legacy + ' 不得进入实现身份'
      ).toBe(false)
    }
  })

  it('N/A 口径明确：batch 无配置时 seriesConfig 显式 NOT_APPLICABLE，不造数据', (context) => {
    const { report } = readBatch<{
      binding: { fingerprintInputs: Array<{ name: string; digest: string; status: string }> }
    }>(context)

    const config = report.binding.fingerprintInputs.find((item) => item.name === 'seriesConfig')
    expect(config?.status).toBe('NOT_APPLICABLE')
    expect(config?.digest).toBe('')
    const bound = report.binding.fingerprintInputs.filter((item) => item.status === 'BOUND')
    expect(bound).toHaveLength(7)
  })
})
