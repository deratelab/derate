#!/usr/bin/env node
'use strict'

const path = require('node:path')
const { buildCliBundle, executeBundle } = require('../shared/cli-bundle.cjs')
const root = path.resolve(__dirname, '../..')
let bundle
try {
  bundle = buildCliBundle(root, path.join(__dirname, 'main.ts'), { forbidDesktop: true })
} catch (error) {
  if (error.message === 'unsupported-dependency') throw new Error('Desktop or workbook adapter in business CLI dependency closure')
  throw error
}
if (process.argv.length === 3 && process.argv[2] === '--bundle') {
  process.stdout.write(bundle.outputFiles[0].text)
} else executeBundle(bundle)
