#!/usr/bin/env node
'use strict'
/**
 * 按执行层运行测试：node tools/developer-cli/run-layer.cjs unit|ui|integration [...vitest flags]
 *
 * 只把分类结果转成 vitest 文件参数，不改 selector、不覆盖 `test` 现有范围。
 */
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const { classifyAll } = require('./lib/test-layers.cjs')

const layer = process.argv[2]
if (!['unit', 'ui', 'integration'].includes(layer)) {
  process.stderr.write(`usage: run-layer.cjs unit|ui|integration [...flags]\n`)
  process.exit(2)
}
const root = path.resolve(__dirname, '../..')
const groups = classifyAll(root)
if (groups[layer].length === 0) {
  process.stderr.write(`no specs classified as ${layer}\n`)
  process.exit(2)
}
const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs')
const result = spawnSync(process.execPath, [vitest, 'run', ...groups[layer], ...process.argv.slice(3)], {
  stdio: 'inherit',
  cwd: root,
  windowsHide: true
})
process.exit(result.status === null ? 1 : result.status)
