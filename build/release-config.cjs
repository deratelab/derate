'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { managedResources } = require('./release-mcp.cjs')

const native = path.resolve(__dirname, '../src-tauri')
const validationPath = path.join(native, 'tauri.validation.conf.json')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))

function resolveRelease({ validation = false } = {}) {
  const base = readJson(path.join(native, 'tauri.conf.json'))
  if (!validation) return {
    ...base,
    bundle: { ...base.bundle, resources: { ...base.bundle.resources, ...managedResources } }
  }

  // Mirror the checked-in Tauri validation profile; no external config is accepted.
  const profile = readJson(validationPath)
  return {
    ...base, ...profile,
    build: { ...base.build, ...profile.build },
    app: { ...base.app, ...profile.app },
    bundle: { ...base.bundle, ...profile.bundle }
  }
}

// Internal fixed merge: generated resource inputs are absent from the base
// profile so direct Cargo builds, tests and validation never require them.
function managedReleaseOverlay() {
  return { bundle: { resources: managedResources } }
}

function managedBuildMode(mode, validation, platform = process.platform) {
  if (validation) return null
  if (mode === 'build') return '1'
  return mode === 'dev' && platform === 'win32' ? 'dev' : null
}

// pnpm tauri accepts native flags directly. Keep a second separator (if
// supplied) for Cargo and route only desktop build/dev through our profiles.
function desktopReleaseArgs(args) {
  const index = args.findIndex(arg => !/^(?:-v+|--verbose)$/.test(arg))
  const mode = args[index]
  if (!['build', 'dev'].includes(mode)) return null
  const flags = [...args.slice(0, index), ...args.slice(index + 1)]
  if (['--help', '-h', '--version', '-V'].includes(args[index + 1])) return null
  return [mode, '--', ...flags]
}

module.exports = { resolveRelease, validationPath, managedReleaseOverlay, managedBuildMode, desktopReleaseArgs }
