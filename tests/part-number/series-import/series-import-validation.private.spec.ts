import path from 'node:path'
import { canonicalRuleBindingPath } from '../../../tools/part-number-series-import/rule-binding-path'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  EXTERNAL_REPLAY_SHA256,
  readReplayFile,
  resolveReplayPath
} from '../../../tools/part-number-series-import/evidence-paths'
import { runEvaluatorCheck } from '../../../tools/part-number-series-import/workflow/run'
import { partDatabase } from '../support/historical-reference-catalog'
import {
  frontendRoot,
  CASE_A,
  CASE_B,
  BASE,
  readBatch,
  readIncrement,
  recipeAt,
  jsonOf,
  workflowWorkspace
} from '../support/workflow-replay'

describe('REWORK R1 — Git 边界与 Level fail-closed', () => {
  it('无效 --base 必须失败，不得 PASS / Level 1 / KNOWN', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      path.join(CASE_A, 'recipe.level1-increment.json'),
      '--base',
      'not-a-real-base',
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    // 必须由 base 校验本身报错（而非后续 git diff 失败或范围为空兜底）
    expect(result.stderr).toMatch(/--base 不是有效基线 commit/)
  })

  it('不存在的 --scope 必须失败，不得静默变成 changedFileCount=0', (context) => {
    const { temporaryDirectory, runCli } = workflowWorkspace(context)
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      path.join(CASE_A, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--scope',
      'docs/maintenance/evidence/does-not-exist',
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    // 必须由 scope 校验本身报错（而非范围为空导致的 UNKNOWN_SCOPE 兜底）
    expect(result.stderr).toMatch(/--scope 目录不存在/)
  })


  it('CLI 实际 diff 与未跟踪文件都进入范围（不吞 Git 错误）', (context) => {
    const { report, status } = readIncrement<{ binding: { changedFileCount: number; changedFiles: string[] } }>(context)
    expect([0, 1, 2]).toContain(status)
    // 未跟踪的 fixture 文件必须出现在实际范围里（此前被 Git 错误吞掉）
    expect(report.binding.changedFileCount).toBeGreaterThan(0)
    expect(report.binding.changedFiles.some((file) => file.includes('samsung-cl'))).toBe(true)
  })
})

describe('REWORK R2 — 配置/recipe 声明必须被验证并消费', () => {
  it('直接 manifest 路径 + supplements 属不支持组合 → 拒绝（不静默忽略）', (context) => {
    const { temporaryDirectory, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    const recipe = recipeAt(dir, 'recipe.level1-increment.json')
    editJson(recipe, (value) => {
      value.supplements = ['nope-missing-supplement.json']
    })
    const out = temporaryDirectory()
    const result = runCli(['workflow', '--input', recipe, '--base', BASE, '--out', out])
    expect(result.status).not.toBe(0)
    expect(result.stderr + result.stdout).toMatch(/supplement/i)
  })

  it('不存在的 runtimeBinding.adapterPath → 拒绝', (context) => {
    const { temporaryDirectory, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    const config = path.join(dir, 'samsung-cl.series-config.json')
    editJson(config, (value) => {
      ;(value.runtimeBinding as Record<string, unknown>).adapterPath = 'src/data/part-number/rules/mlcc/does-not-exist.ts'
    })
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      recipeAt(dir, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    expect(result.stderr + result.stdout).toMatch(/adapterPath|runtime/i)
  })

  it('未登记的 verificationPreset → 拒绝', (context) => {
    const { temporaryDirectory, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    const config = path.join(dir, 'samsung-cl.series-config.json')
    editJson(config, (value) => {
      value.verificationPreset = 'made-up-preset'
    })
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      recipeAt(dir, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    expect(result.stderr + result.stdout).toMatch(/preset/i)
  })

  it('非法字段映射（voltage→inductance，单位本身合法）→ 由字段语义检查拒绝', (context) => {
    const { temporaryDirectory, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    const config = path.join(dir, 'samsung-cl.series-config.json')
    editJson(config, (value) => {
      ;(value.fieldMappings as Array<Record<string, unknown>>).push({
        sourceField: 'voltage',
        specField: 'inductance',
        unit: null
      })
    })
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      recipeAt(dir, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/不能映射到/)
  })

  it('编造单位（size→size，unit=furlong）→ 由单位检查拒绝', (context) => {
    const { temporaryDirectory, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    const config = path.join(dir, 'samsung-cl.series-config.json')
    editJson(config, (value) => {
      ;(value.fieldMappings as Array<Record<string, unknown>>).push({
        sourceField: 'size',
        specField: 'size',
        unit: 'furlong'
      })
    })
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      recipeAt(dir, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/单位未登记/)
  })

  it('config.category 与 manifest 不一致 → 拒绝（不能只比 seriesKey）', (context) => {
    const { temporaryDirectory, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    const config = path.join(dir, 'samsung-cl.series-config.json')
    editJson(config, (value) => {
      value.category = 'inductor'
    })
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      recipeAt(dir, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
    expect(result.stderr + result.stdout).toMatch(/category|身份/i)
  })

  it('Samsung fixture binding 指向真实存在的规则文件', () => {
    const config = jsonOf<{ runtimeBinding: { adapterPath: string } }>(
      path.join(CASE_A, 'samsung-cl.series-config.json')
    )
    expect(config.runtimeBinding.adapterPath).toBe('src/data/part-number/rules/mlcc/samsung.definitions.ts')
    const migrated = canonicalRuleBindingPath(config.runtimeBinding.adapterPath)
    expect(migrated).toBe('src/domain/part-number/rules/mlcc/samsung.definitions.ts')
    expect(existsSync(path.join(frontendRoot, migrated))).toBe(true)
  })
})

describe('REWORK R3 — oracle 与 actual 转换路径独立', () => {
  it('案例 A 的 fixture manifest 必须是既有合格 manifest 的隔离子集（逐字一致，非再生成）', () => {
    const manifest = jsonOf<{ skuEvidence: Array<Record<string, unknown>>; sources: Array<Record<string, unknown>> }>(
      path.join(CASE_A, 'increment', 'samsung-cl.source-manifest.v1.json')
    )
    const production = jsonOf<{ skuEvidence: Array<Record<string, unknown>>; sources: Array<Record<string, unknown>> }>(
      path.join(frontendRoot, 'docs/maintenance/evidence/part-number/series-import/samsung-cl.source-manifest.v1.json')
    )
    const productionPns = (production.skuEvidence as Array<{ partNumber: string }>)
      .map((item) => item.partNumber)
      .sort()
    const fixturePns = (manifest.skuEvidence as Array<{ partNumber: string }>)
      .map((item) => item.partNumber)
      .sort()
    expect(fixturePns).toEqual(productionPns)

    // actual 侧必须逐字来自既有合格 manifest（隔离子集），不得由 oracle 生成器重新归一化
    const productionById = new Map(
      (production.skuEvidence as Array<{ partNumber: string }>).map((item) => [item.partNumber, item])
    )
    for (const entry of manifest.skuEvidence as Array<{ partNumber: string }>) {
      expect(entry, entry.partNumber).toEqual(productionById.get(entry.partNumber))
    }
    const productionSourceIds = (production.sources as Array<{ sourceId: string }>)
      .map((item) => item.sourceId)
      .sort()
    const fixtureSourceIds = (manifest.sources as Array<{ sourceId: string }>).map((item) => item.sourceId).sort()
    expect(fixtureSourceIds).toEqual(productionSourceIds)
  })

  it('oracle 生成器不得与 manifest 生成共用字段归一实现（结构独立性）', () => {
    const fixtureRel = 'docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1'
    const files = Object.keys(EXTERNAL_REPLAY_SHA256)
      .filter((key) => key.startsWith(fixtureRel + '/') && !key.slice(fixtureRel.length + 1).includes('/'))
      .map((key) => key.slice(fixtureRel.length + 1))
      .filter((name) => name.endsWith('.py'))
    // 至少存在两个独立脚本：一个产 manifest（子集），一个产 oracle（读 raw 转录）
    expect(files).toContain('build_case_a_manifest.py')
    expect(files).toContain('build_case_a_oracle.py')
    const manifestScript = readReplayFile(`${fixtureRel}/build_case_a_manifest.py`, process.env, frontendRoot).toString('utf8')
    const oracleScript = readReplayFile(`${fixtureRel}/build_case_a_oracle.py`, process.env, frontendRoot).toString('utf8')
    // manifest 侧不得含字段归一函数（说明它是读取既有 manifest 的子集，而非重新归一化）
    expect(manifestScript).not.toMatch(/def normalize_/)
    expect(oracleScript).toMatch(/def normalize_/)
  })

  it('承重反例：oracle 电压被改成恒定 99 → 必须 MISMATCH 且 workflow 失败', (context) => {
    const { temporaryDirectory, inputRelative, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    const oraclePath = path.join(dir, 'increment', 'samsung-cl.oracle-corpus.json')
    editJson(oraclePath, (value) => {
      for (const item of value.expectations as Array<Record<string, unknown>>) {
        ;(item.fields as Record<string, string>).voltage = '99VDC'
      }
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
    const report = jsonOf<{ status: string; oracle: { counts: Record<string, number> } }>(
      path.join(out, 'workflow-report.json')
    )
    // 共享转换错误必须被检出：全部 MISMATCH（状态另受分级影响）
    expect(report.status).not.toBe('PASS')
    expect(report.oracle.counts.MISMATCH).toBe(5)
    expect(report.oracle.counts.MATCH).toBe(0)
  })
})

describe('REWORK R4 — 执行链路完成状态', () => {
  it('batch 无 supplements 也必须产出 proposal（统一入口不等于旧 source-batch）', (context) => {
    const { report, status } = readBatch<{ proposal: { counts: Record<string, number> | null } }>(context)
    expect([0, 1, 2]).toContain(status)
    expect(report.proposal.counts).not.toBeNull()
    expect(report.proposal.counts?.DEFERRED).toBe(1692)
  })


  it('应命中却 0 matched 的 evaluator 结果不得 PASS', (context) => {
    const { report, status } = readIncrement<{
      status: string
      evaluator: { checked: number; matched: number; misses: string[] }
    }>(context)
    expect([0, 1, 2]).toContain(status)
    expect(report.evaluator.matched).toBe(report.evaluator.checked)
    expect(report.evaluator.misses).toEqual([])
  })

  it('实际消费来源 BLOCKED → 不得 PASS', (context) => {
    const { temporaryDirectory, runCli, fixtureCopy, editJson } = workflowWorkspace(context)
    const dir = fixtureCopy(CASE_A)
    editJson(path.join(dir, 'increment', 'samsung-cl.source-manifest.v1.json'), (value) => {
      for (const source of value.sources as Array<Record<string, unknown>>) {
        source.sha256 = 'F'.repeat(64)
      }
    })
    const out = temporaryDirectory()
    const result = runCli([
      'workflow',
      '--input',
      recipeAt(dir, 'recipe.level1-increment.json'),
      '--base',
      BASE,
      '--out',
      out
    ])
    expect([0, 1, 2]).toContain(result.status)
    expect(result.status).not.toBe(0)
  })

  it('报告区分「必需检查已完成」与「仅列出待办」', (context) => {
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
    const report = jsonOf<{ level: { requiredChecks: string[]; checks: { completed: string[]; pending: string[] } } }>(
      path.join(out, 'workflow-report.json')
    )
    expect(report.level.checks.completed.length).toBeGreaterThan(0)
    expect(report.level.checks.pending.length).toBeGreaterThan(0)
    // 已完成的必须是本次真正执行过的（含 oracle 与 evaluator），不是把清单原样当完成
    expect(report.level.checks.completed.join()).toMatch(/oracle/)
  })
})

it('重叠的回放仓库不能互改夹具，先完成的案例只释放自己的目录', (context) => {
  const cleanup: Array<() => void> = []
  const first = workflowWorkspace({ onTestFinished: fn => cleanup.push(fn) })
  const second = workflowWorkspace(context)
  const name = 'recipe.level1-increment.json'
  const replayRel = `docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/${name}`
  const original = readReplayFile(replayRel, process.env, frontendRoot).toString('utf8')
  const archivedPath = resolveReplayPath(replayRel, process.env, frontendRoot)
  const sibling = path.join(second.fixtureCopy(CASE_A), name)
  const out = second.temporaryDirectory()
  const firstOut = first.temporaryDirectory()
  let copy: string
  try {
    copy = path.join(first.fixtureCopy(CASE_A), name)
    first.editJson(copy, value => { value.isolationProbe = true })
    expect(readFileSync(copy, 'utf8')).not.toBe(original)
    expect(() => first.editJson(sibling, () => {})).toThrow('只允许修改本用例')
    expect(() => first.editJson(archivedPath, () => {
      throw new Error('不得调用变异函数')
    })).toThrow('只允许修改本用例')
  } finally {
    for (const release of cleanup) release()
  }
  expect(existsSync(firstOut)).toBe(false)
  expect(existsSync(copy)).toBe(false)
  expect(existsSync(out)).toBe(true)
  expect(readFileSync(sibling, 'utf8')).toBe(original)
  expect(readReplayFile(replayRel, process.env, frontendRoot).toString('utf8')).toBe(original)
})

describe('evaluator 零候选目标登记', () => {
  it('缺失目标不触发 page-invalid，准确登记 miss 并继续检查后续目标', () => {
    const targets = partDatabase
      .filter((entry) => entry.category === 'inductor')
      .slice(0, 4)
      .map(({ partNumber, category }) => ({ partNumber, category }))
    const missing = targets[2]
    const entries = targets
      .filter((_, index) => index !== 2)
      .map((target) => ({
        ...partDatabase.find((entry) => entry.partNumber === target.partNumber)!,
        inProposal: true as const
      }))

    expect(runEvaluatorCheck(entries, targets)).toEqual({
      checked: 4,
      matched: 3,
      misses: [`${missing.partNumber}(${missing.category})`],
      unavailable: []
    })
  })
})
