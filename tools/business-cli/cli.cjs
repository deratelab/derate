#!/usr/bin/env node
'use strict'

const path = require('node:path')
const Module = require('node:module')
const { buildSync } = require('esbuild')
const root = path.resolve(__dirname, '../..')
const bundle = buildSync({
  entryPoints: [path.join(__dirname, 'main.ts')],
  tsconfig: path.join(root, 'tsconfig.tools.json'),
  absWorkingDir: root,
  bundle: true,
  write: false,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  metafile: true
})
if (Object.keys(bundle.metafile.inputs).some(file => /(?:node_modules[\\/].*(?:vue|pinia|@tauri-apps)|virtual:derate-workbook)/.test(file))) {
  throw new Error('Desktop or workbook adapter in business CLI dependency closure')
}
const content = bundle.outputFiles[0].text
if (process.argv.length === 3 && process.argv[2] === '--bundle') {
  process.stdout.write(content)
} else {
  const compiled = new Module(__filename, module)
  compiled.filename = __filename
  compiled.paths = module.paths
  compiled._compile(content, __filename)
}
