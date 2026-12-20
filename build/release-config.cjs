'use strict'

const fs = require('node:fs')
const path = require('node:path')

const native = path.resolve(__dirname, '../src-tauri')
const validationPath = path.join(native, 'tauri.validation.conf.json')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))

function resolveRelease({ validation = false } = {}) {
  const base = readJson(path.join(native, 'tauri.conf.json'))
  if (!validation) return base

  // Mirror the checked-in Tauri validation profile; no external config is accepted.
  const profile = readJson(validationPath)
  return {
    ...base, ...profile,
    build: { ...base.build, ...profile.build },
    app: { ...base.app, ...profile.app },
    bundle: { ...base.bundle, ...profile.bundle },
    plugins: {
      ...base.plugins, ...profile.plugins,
      updater: { ...base.plugins.updater, ...profile.plugins.updater }
    }
  }
}

module.exports = { resolveRelease, validationPath }
