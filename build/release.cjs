#!/usr/bin/env node
'use strict'

const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { resolveRelease, validationPath } = require('./release-config.cjs')

function main(args) {
  const mode = args.shift()
  if (!['build', 'dev', 'web', 'inspect'].includes(mode)) {
    throw Error('Usage: node build/release.cjs build|dev|web|inspect [--validation] [-- native CLI arguments]')
  }
  const validation = args[0] === '--validation'
  if (validation) args.shift()
  if (args.length && args.shift() !== '--') throw Error('Only --validation is supported before the argument separator')
  if (args.some(argument => /^(?:--config(?:=|$)|-c|--features(?:=|$)|-F)/.test(argument))) {
    throw Error('Release profiles are fixed; use --validation to select the isolated test host')
  }
  if (args.length && ['web', 'inspect'].includes(mode)) throw Error('Native flags require build or dev')
  if (mode === 'inspect') {
    const config = resolveRelease({ validation })
    if (config.plugins.updater.pubkey) config.plugins.updater.pubkey = '(configured; withheld)'
    console.log(JSON.stringify(config, null, 2))
    return 0
  }

  const env = { ...process.env }
  delete env.TAURI_CONFIG
  const cli = mode === 'web'
    ? [path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js'), 'build', '--mode', validation ? 'workbench-validation' : 'tools']
    : [require.resolve('@tauri-apps/cli/tauri.js'), mode,
      ...(validation ? ['--config', validationPath, '--features', 'workbench-validation'] : []), ...args]
  const child = spawnSync(process.execPath, cli, { cwd: path.resolve(__dirname, '..'), env, stdio: 'inherit', windowsHide: true })
  if (child.error) throw child.error
  return child.status ?? 1
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  console.error('Derate release:', error.message)
  process.exitCode = 1
}
