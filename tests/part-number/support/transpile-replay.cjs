'use strict'

// 仅由同一隔离仓的逐文件变异测试通过 node --require 加载。
// 首次运行用真实编译器记录转译结果；后续进程只读，文件名、源码或选项变化即重新编译。
// 不缓存模块实例、Git 查询、CLI 输出或业务判定。
const { createHash } = require('node:crypto')
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const ts = require('typescript')
const file = process.env.DERATE_TEST_TRANSPILES
const recording = !existsSync(file)
const entries = recording ? {} : JSON.parse(readFileSync(file, 'utf8'))

function transpileModule(source, options) {
  const key = createHash('sha256').update(JSON.stringify([ts.version, options, source])).digest('hex')
  if (!recording && Object.hasOwn(entries, key)) return { outputText: entries[key] }
  const result = ts.transpileModule(source, options)
  if (recording && !result.diagnostics?.length && !result.sourceMapText) entries[key] = result.outputText
  return result
}

// 隔离子进程内只包装 TypeScript 的单文件转译。正式入口仍读取原始源码并执行其模块加载器。
require.cache[require.resolve('typescript')].exports = Object.create(ts, {
  transpileModule: { value: transpileModule }
})
if (recording) {
  process.once('exit', () => writeFileSync(file, JSON.stringify(entries), { flag: 'wx' }))
}
