'use strict'

const fs = require('node:fs')
const path = require('node:path')

function browserTarget(env = process.env, chromium = require('playwright').chromium) {
  const override = env.TAURI_VERIFY_EDGE_EXECUTABLE
  if (override) return {
    name: 'custom Chromium executable',
    executable: override,
    options: { headless: true, executablePath: override },
    available: path.isAbsolute(override) && fs.statSync(override, { throwIfNoEntry: false })?.isFile() === true,
    missing: 'TAURI_VERIFY_EDGE_EXECUTABLE must point to an existing absolute executable path'
  }

  const executable = chromium.executablePath()
  return {
    name: 'Playwright Chromium',
    executable,
    options: { headless: true, channel: 'chromium' },
    available: fs.statSync(executable, { throwIfNoEntry: false })?.isFile() === true,
    missing: 'Playwright Chromium (run pnpm exec playwright install chromium; on Linux add --with-deps)'
  }
}

async function launchBrowser() {
  const { chromium } = require('playwright')
  const target = browserTarget(process.env, chromium)
  if (!target.available) throw Error(target.missing)
  return { browser: await chromium.launch(target.options), executor: target.name }
}

module.exports = { browserTarget, launchBrowser }
