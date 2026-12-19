'use strict'
/**
 * 测试执行层唯一分类（Unit / UI / Integration）。
 *
 * 依据实际事实判定，而不是文件名风格：
 * - Integration：工具目录、本地静态依赖闭包的子进程调用或显式动态进程标记；
 * - UI：文件头声明 jsdom，或位于 tests/components（组件挂载与交互）；
 * - Unit：其余纯业务 / 结构守护。
 *
 * 每个 spec 由规则得到恰好一个执行层，不需要逐文件登记，也不改变现有 `test` 范围。
 */
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const INTEGRATION_PREFIXES = ['tests/developer-cli/']

/** 列出仓库内全部 spec（tests 目录下 .spec.ts），返回 POSIX 相对路径。 */
function listSpecs(root) {
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.private.spec.ts')) out.push(path.relative(root, full).split(path.sep).join('/'))
    }
  }
  walk(path.join(root, 'tests'))
  return out.sort()
}

/** 分类单个 spec：'unit' | 'ui' | 'integration'。 */
function classifier(root) {
  const imports = new Map()
  const processResults = new Map()
  function hasProcessBoundary(file, seen = new Set()) {
    if (processResults.has(file)) return processResults.get(file)
    if (seen.has(file)) return false
    seen.add(file)
    if (!imports.has(file)) {
      const text = fs.readFileSync(file, 'utf8')
      // 复用 TypeScript 词法预处理，识别 import/export/dynamic import/require；不构建规则 DSL。
      imports.set(file, ts.preProcessFile(text, true, true).importedFiles.map(ref => ref.fileName))
    }
    for (const ref of imports.get(file)) {
      if (ref === 'child_process' || ref === 'node:child_process') return true
      const local = ref.startsWith('.') ? path.resolve(path.dirname(file), ref) :
        ref.startsWith('@/') ? path.resolve(root, 'src', ref.slice(2)) : null
      if (!local || !local.startsWith(path.resolve(root) + path.sep)) continue
      const target = [local, ...['.ts', '.cjs', '.js', '/index.ts'].map(ext => local + ext)]
        .find(candidate => /\.(?:ts|cjs|js)$/.test(candidate) && fs.existsSync(candidate) && fs.statSync(candidate).isFile())
      if (target && hasProcessBoundary(target, seen)) return true
    }
    return false
  }
  function usesProcess(file) {
    const seen = new Set()
    const result = hasProcessBoundary(file, seen)
    if (result) processResults.set(file, true)
    // 只有完整闭包都无进程边界时才缓存 false，避免循环依赖中的提前负缓存。
    else for (const visited of seen) processResults.set(visited, false)
    return result
  }
  return file => {
    const normalized = file.replace(/\\/g, '/')
    if (INTEGRATION_PREFIXES.some(prefix => normalized.startsWith(prefix))) return 'integration'
    const absolute = path.resolve(root, normalized)
    const text = fs.readFileSync(absolute, 'utf8')
    // 静态本地依赖闭包保守分类；计算型动态边界可显式标记，不能依赖系列文件名。
    if (text.includes('@partbench-integration') || usesProcess(absolute)) return 'integration'
    if (normalized.startsWith('tests/components/') || text.includes('@vitest-environment jsdom')) return 'ui'
    return 'unit'
  }
}

function classify(file, root = process.cwd()) {
  return classifier(root)(file)
}

/** 全量分类结果（按执行层分组，顺序稳定）。 */
function classifyAll(root = process.cwd()) {
  const groups = { unit: [], ui: [], integration: [] }
  const classifyFile = classifier(root)
  for (const file of listSpecs(root)) groups[classifyFile(file)].push(file)
  return groups
}

module.exports = { listSpecs, classify, classifyAll }
