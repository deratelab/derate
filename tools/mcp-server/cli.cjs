#!/usr/bin/env node
'use strict'

const path = require('node:path')
const { buildCliBundle, executeBundle } = require('../shared/cli-bundle.cjs')
function buildMcpBundle() {
  const root = path.resolve(__dirname, '../..')
  return buildCliBundle(root, path.join(__dirname, 'main.ts'), { forbidDesktop: true })
}
module.exports = { buildMcpBundle }

if (require.main === module) {
  try {
    const bundle = buildMcpBundle()
    if (process.argv.length === 3 && process.argv[2] === '--bundle') {
      process.stdout.write(bundle.outputFiles[0].text)
    } else executeBundle(bundle)
  } catch {
    process.stderr.write('mcp-startup-unavailable\n')
    process.exitCode = 2
  }
}
