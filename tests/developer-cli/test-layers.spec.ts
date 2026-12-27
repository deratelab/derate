/**
 * 测试执行层分类契约：每个 spec 唯一归属 Unit / UI / Integration，全集无遗漏。
 *
 * 分类只依据实际事实（真实 CLI/Git/子进程边界、jsdom 文件头），
 * 不需要逐文件登记；现有 `test` 选择范围不变，新增 test:unit/ui/integration 精确入口。
 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const requireCjs = createRequire(import.meta.url)
const layers = requireCjs(path.join(ROOT, 'tools/developer-cli/lib/test-layers.cjs')) as {
  listSpecs: (root: string) => string[]
  classify: (file: string, root?: string) => 'unit' | 'ui' | 'integration'
  classifyAll: (root?: string) => Record<'unit' | 'ui' | 'integration', string[]>
}

describe('执行层分类', () => {
  it('每个 spec 恰好归属一个执行层，全集无遗漏', () => {
    const all = layers.listSpecs(ROOT)
    const groups = layers.classifyAll(ROOT)
    const assigned = [...groups.unit, ...groups.ui, ...groups.integration]
    expect(new Set(assigned).size).toBe(assigned.length)
    expect(assigned.sort()).toEqual([...all].sort())
    expect(groups.unit.length).toBeGreaterThan(0)
    expect(groups.ui.length).toBeGreaterThan(0)
    expect(groups.integration.length).toBeGreaterThan(0)
  })

  it('真实进程/CLI 边界归入 Integration，jsdom 组件归入 UI', () => {
    const processSpecs = [
      'tests/developer-cli/closeout-boundaries.spec.ts',
      'tests/developer-cli/verify-cli.spec.ts',
      'tests/part-number/series-import/samsung-cl-series-import.private.spec.ts',
      'tests/part-number/series-import/scientic-catalog-match.private.spec.ts',
      'tests/part-number/series-import/scientic-package-defaults-override.private.spec.ts',
      'tests/part-number/series-import/scientic-source-contract-corpus.private.spec.ts',
      'tests/part-number/series-import/series-import-catalog-match.private.spec.ts',
      'tests/part-number/series-import/series-import-source-contract.private.spec.ts',
      'tests/part-number/series-import/series-import-validation.spec.ts',
      'tests/part-number/series-import/series-import-fingerprint.private.spec.ts',
      'tests/part-number/series-import/series-import-dependencies.spec.ts',
      'tests/part-number/series-import/series-import-workflow.spec.ts'
    ]
    for (const file of processSpecs) {
      const candidate = existsSync(path.join(ROOT, file)) ? file : file.replace(/\.spec\.ts$/, '.private.spec.ts')
      expect(layers.classify(candidate), candidate).toBe('integration')
    }
    expect(layers.classify('tests/domain/part-number/categories/resistor-category-module.spec.ts')).toBe('unit')
    expect(layers.classify('tests/domain/part-number/categories/inductor-category-module.spec.ts')).toBe('unit')
    expect(layers.classify('tests/components/app/ToolShell.spec.ts')).toBe('ui')
    expect(layers.classify('tests/part-number/module.private.spec.ts')).toBe('unit')
    expect(layers.classify('tests/part-number/series-import/series-import-fingerprint.spec.ts')).toBe('unit')
  })

  it('分层运行器拒绝未知执行层（fail-closed）', () => {
    const res = spawnSync(process.execPath, [path.join(ROOT, 'tools/developer-cli/run-layer.cjs'), 'e2e'], {
      cwd: ROOT,
      encoding: 'utf8'
    })
    expect(res.status).toBe(2)
    expect(res.stderr).toContain('usage: run-layer.cjs')
  })

  it('使用显式仓库根，新名称的进程及共享 helper 边界不会落入 Unit', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'derate-test-layers-'))
    try {
      mkdirSync(path.join(root, 'tests'), { recursive: true })
      const files = {
        'plain.spec.ts': 'export const value = 1',
        'licensed.private.spec.ts': "throw new Error('must not be discovered by public lanes')",
        'new-category.spec.ts': "import './helper'",
        'helper.ts': "export { spawnSync } from 'node:child_process'",
        'isolated-ui.spec.ts': '// @vitest-environment jsdom\nexport const value = 1',
        'dynamic.spec.ts': '// @partbench-integration\nexport const value = 1'
      }
      for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, 'tests', name), text)
      mkdirSync(path.join(root, 'tests', 'e2e'))
      writeFileSync(path.join(root, 'tests', 'e2e', 'not-vitest.spec.ts'), "throw Error('not a Vitest file')")
      expect(layers.classifyAll(root)).toEqual({
        unit: ['tests/plain.spec.ts'],
        ui: ['tests/isolated-ui.spec.ts'],
        integration: ['tests/dynamic.spec.ts', 'tests/new-category.spec.ts']
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
