import { defineConfig } from '@playwright/test'
import { statSync } from 'node:fs'
import path from 'node:path'

const port = process.env.TAURI_VERIFY_PORT || '5193'
const borrowed = process.env.TAURI_VERIFY_BASE_URL
const baseURL = (borrowed || 'http://127.0.0.1:' + port).replace(/\/$/, '')
const address = new URL(baseURL)
if (!Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) throw Error('Invalid E2E port')
if (!['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname) || address.protocol !== 'http:' || address.pathname !== '/' || address.username || address.password || address.search || address.hash) {
  throw Error('E2E requires an HTTP loopback origin')
}
const override = process.env.TAURI_VERIFY_EDGE_EXECUTABLE
if (override && (!path.isAbsolute(override) || !statSync(override, { throwIfNoEntry: false })?.isFile())) {
  throw Error('TAURI_VERIFY_EDGE_EXECUTABLE must point to an existing absolute executable path')
}

const runDir = path.resolve(process.env.TAURI_VERIFY_RUN_DIR || '.agent')
const outputRoot = path.join(runDir, 'playwright-results')

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.e2e.js',
  outputDir: outputRoot,
  workers: 1,
  retries: 0,
  timeout: 600_000,
  reporter: [['list'], ['json', { outputFile: path.join(runDir, 'playwright-report.json') }]],
  use: {
    baseURL,
    browserName: 'chromium',
    ...(override ? { launchOptions: { executablePath: override } } : { channel: 'chromium' }),
    headless: true,
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 240_000,
    navigationTimeout: 240_000
  },
  webServer: borrowed ? undefined : {
    command: 'node node_modules/vite/bin/vite.js --mode tools --host 127.0.0.1 --port ' + Number(port) + ' --strictPort',
    url: baseURL + '/tools/part-number-routing/browser.html',
    reuseExistingServer: false,
    timeout: 120_000
  },
  projects: ['routing', 'workbench', 'catalog', 'locales', 'managed-mcp', 'material-diagnostics'].map(name => ({
    name,
    testMatch: name + '.e2e.js',
    outputDir: path.join(outputRoot, name)
  }))
})
