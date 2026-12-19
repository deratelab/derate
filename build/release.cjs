#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { resolveRelease } = require('./release-config.cjs')

function main(args) {
  const mode = args.shift()
  if (!['build', 'dev', 'web', 'inspect'].includes(mode)) {
    throw Error('Usage: node build/release.cjs build|dev|web|inspect [--validation] [--config overlay.json] [-- native CLI arguments]')
  }
  let validation = false
  let overlayFile
  while (args.length > 0) {
    const option = args.shift()
    if (option === '--') break
    if (option === '--validation' && !validation) validation = true
    else if (option === '--config' && !overlayFile && args[0] && !args[0].startsWith('-')) overlayFile = path.resolve(args.shift())
    else throw Error('Unknown or duplicate release option: ' + option)
  }
  if (args.some(argument => /^(?:--config(?:=|$)|-c|--features(?:=|$)|-F)/.test(argument))) {
    throw Error('Use release wrapper --config and --validation, not native flags for those options')
  }
  if (args.length && ['web', 'inspect'].includes(mode)) throw Error('Native flags require build or dev')
  const release = resolveRelease({ overlayFile, validation })
  if (mode === 'inspect') {
    const config = JSON.parse(JSON.stringify(release.config))
    if (config.plugins.updater.pubkey) config.plugins.updater.pubkey = '(configured; withheld)'
    console.log(JSON.stringify({ ...release, config }, null, 2))
    return 0
  }

  const ownTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'derate-release-'))
  try {
    const configFile = path.join(ownTemp, 'tauri.json')
    const frontendFile = path.join(ownTemp, 'frontend.json')
    fs.writeFileSync(configFile, JSON.stringify(release.config))
    fs.writeFileSync(frontendFile, JSON.stringify(release.frontend))
    const env = { ...process.env, DERATE_RELEASE_FRONTEND: frontendFile, DERATE_RELEASE_SEED: release.seedPath }
    delete env.TAURI_CONFIG
    delete env.DERATE_RELEASE_PUBLIC_DIR
    if (release.faviconPath) {
      const web = path.join(ownTemp, 'public')
      fs.mkdirSync(web)
      fs.copyFileSync(release.faviconPath, path.join(web, 'favicon.ico'))
      env.DERATE_RELEASE_PUBLIC_DIR = web
    }
    const cli = mode === 'web'
      ? [path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js'), 'build', '--mode', validation ? 'workbench-validation' : 'tools']
      : [require.resolve('@tauri-apps/cli/tauri.js'), mode, '--config', configFile,
        ...(validation ? ['--features', 'workbench-validation'] : []), ...args]
    const child = spawnSync(process.execPath, cli, { env, stdio: 'inherit', windowsHide: true })
    if (child.error) throw child.error
    return child.status ?? 1
  } finally {
    // Only our own create-new temporary directory is eligible for cleanup.
    if (path.dirname(ownTemp) === os.tmpdir() && path.basename(ownTemp).startsWith('derate-release-')) {
      for (const file of ['tauri.json', 'frontend.json', 'public/favicon.ico']) {
        const target = path.join(ownTemp, file)
        if (fs.existsSync(target)) fs.unlinkSync(target)
      }
      const web = path.join(ownTemp, 'public')
      if (fs.existsSync(web)) fs.rmdirSync(web)
      fs.rmdirSync(ownTemp)
    }
  }
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  console.error('Derate release:', error.message)
  process.exitCode = 1
}
