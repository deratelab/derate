const { spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const { launchBrowser } = require('../developer-cli/lib/browser.cjs')
const port = process.env.TAURI_VERIFY_MANAGED_MCP_PORT || '54402'
const base = 'http://127.0.0.1:' + port

async function main() {
  const server = spawn(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      '--mode',
      'tools',
      '--host',
      '127.0.0.1',
      '--port',
      port,
      '--strictPort'
    ],
    { stdio: 'ignore', windowsHide: true }
  )
  let browser
  try {
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) throw Error('Isolated Vite exited')
      try {
        if ((await fetch(base)).ok) break
      } catch {}
      if (i === 99) throw Error('Isolated Vite not ready')
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    browser = (await launchBrowser()).browser
    const page = await browser.newPage({ viewport: { width: 1080, height: 720 } })
    const errors = []
    page.on('pageerror', (error) => {
      errors.push(error.message)
      console.error('isolated-page-error:', error.message)
    })
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('isolated-page-console:', message.text())
    })
    await page.route('**/*', (route) =>
      route.request().url().startsWith(base) ? route.continue() : route.abort()
    )
    await page.addInitScript(() => {
      const initial = {
        supported: true,
        state: 'unconfigured',
        nodeSelected: false,
        canEnable: false,
        minNodeMajor: 20,
        observedSessions: 0,
        catalogAvailable: false
      }
      const ready = {
        ...initial,
        state: 'disabled',
        nodeSelected: true,
        canEnable: true,
        nodePath: 'D:\\Program Files\\nodejs\\node.exe',
        source: 'official-node',
        version: '20.19.4',
        architecture: 'x64'
      }
      const detectedToken = '11111111-2222-4333-8444-555555555555'
      let status = initial,
        chooseCount = 0,
        stopCount = 0
      window.__mcpCalls = []
      window.__mcpClipboard = []
      // Synthetic page-local clipboard, never the host's clipboard.
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value) => {
            window.__mcpClipboard.push(value)
          }
        }
      })
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (cmd, args) => {
          if (cmd.startsWith('managed_mcp_')) {
            window.__mcpCalls.push([cmd, args ?? {}])
            if (cmd === 'managed_mcp_status') return status
            if (cmd === 'managed_mcp_detect_nodes') {
              return [
                {
                  token: detectedToken,
                  path: 'D:\\Program Files\\nodejs\\node.exe',
                  version: '20.19.4',
                  architecture: 'x64',
                  eligible: true
                },
                {
                  path: 'C:\\Legacy\\node.exe',
                  version: '18.20.4',
                  architecture: 'x64',
                  eligible: false,
                  code: 'runtime-version-invalid'
                }
              ]
            }
            if (cmd === 'managed_mcp_select_detected') {
              if (args?.token !== detectedToken) throw Error('Unexpected token')
              status = ready
              return status
            }
            if (cmd === 'managed_mcp_choose_node') {
              if (++chooseCount === 1) return { ...status, cancelled: true }
              status = ready
              return status
            }
            if (cmd === 'managed_mcp_enable') {
              status = { ...ready, state: 'enabled', canEnable: false }
              return status
            }
            if (cmd === 'managed_mcp_disable') {
              status =
                ++stopCount === 1
                  ? { ...ready, state: 'stopping', canEnable: false, observedSessions: 1 }
                  : ready
              return status
            }
            if (cmd === 'managed_mcp_recheck') {
              status = { ...ready, canEnable: false, code: 'runtime-signature-invalid' }
              return status
            }
            if (cmd === 'managed_mcp_template')
              return {
                command: 'D:\\Synthetic folder\\合成\\derate-catalog.exe',
                args: ['managed-mcp']
              }
            throw Error('Unexpected synthetic managed command')
          }
          if (cmd === 'plugin:app|version') return 'browser-bridge'
          if (cmd === 'diagnostics_status') return true
          if (cmd === 'catalog_local_hold') return 'fixture-empty-lease'
          if (cmd === 'catalog_local_summary')
            return {
              protocolVersion: 'derate.catalog/1.0',
              generation: 0,
              snapshotKey: 'fixture-empty',
              mounts: [],
              history: [],
              counts: { draft: 0, verified: 0, tombstone: 0 }
            }
          return null
        }
      }
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    })
    page.setDefaultTimeout(120000)
    const uri =
      base +
      '/tools/part-number-routing/workbench.html?route=' +
      encodeURIComponent('/tools/settings')
    await page.goto(uri, { waitUntil: 'commit' })
    const locale = page.locator('#desktop-locale')
    await locale.waitFor({ timeout: 60000 }).catch(async (error) => {
      console.error((await page.locator('body').innerText()).slice(0, 2000))
      throw error
    })
    assert.equal(await locale.inputValue(), 'zh-CN')
    await locale.selectOption('en-US')
    await page.keyboard.press('Control+k')
    const search = page.getByPlaceholder('Search tools by name or description (Ctrl+K)')
    await search.fill('Managed MCP')
    await page.getByText('Managed MCP', { exact: true }).last().waitFor()
    await page.keyboard.press('Enter')
    const settings = page.getByTestId('managed-mcp-settings')
    await settings.waitFor()
    const by = (name) => page.getByTestId('managed-mcp-' + name)
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="managed-mcp-status"]')?.textContent?.trim() ===
        'Not configured'
    )
    assert.equal(await by('enable').isDisabled(), true)
    assert.equal(await settings.locator('input[type=checkbox]:disabled:not(:checked)').count(), 2)
    assert.match(await by('value').innerText(), /offline circuit calculators/i)
    assert.doesNotMatch(await by('value').innerText(), /Catalog/i)
    assert.equal(await by('step-runtime').getAttribute('data-step-state'), 'current')
    assert.equal(await by('step-service').getAttribute('data-step-state'), 'upcoming')
    assert.equal(await by('step-client').getAttribute('data-step-state'), 'upcoming')
    assert.equal(await by('format-cards').locator('img').count(), 0)
    assert.equal(await by('try-section').locator('input, textarea').count(), 0)
    await by('choose').focus()
    await page.keyboard.press('Enter')
    await by('notice').getByText('Selection cancelled. Configuration unchanged.').waitFor()
    await by('detect').click()
    await by('detected-list').waitFor()
    assert.match(await by('detected-list').innerText(), /D:\\Program Files\\nodejs\\node\.exe/)
    assert.equal(await by('use-detected').nth(1).isDisabled(), true)
    await by('use-detected').first().click()
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="managed-mcp-enable"]')?.disabled
    )
    assert.equal((await by('node-path').innerText()).trim(), 'D:\\Program Files\\nodejs\\node.exe')
    assert.equal(await by('step-runtime').getAttribute('data-step-state'), 'done')
    assert.equal(await by('step-service').getAttribute('data-step-state'), 'current')
    await by('enable').click()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="managed-mcp-status"]')?.textContent?.trim() ===
        'Enabled'
    )
    assert.equal(await by('step-service').getAttribute('data-step-state'), 'done')
    assert.equal(await by('step-client').getAttribute('data-step-state'), 'current')
    await by('disable').click()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="managed-mcp-disable"]')?.textContent?.trim() ===
        'Retry stop'
    )
    assert.equal(await by('step-service').getAttribute('data-step-state'), 'blocked')
    await by('disable').click()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="managed-mcp-status"]')?.textContent?.trim() ===
        'Disabled'
    )
    await by('preview').click()
    const preview = by('template')
    await preview.waitFor()
    const parsed = JSON.parse(await preview.inputValue())
    assert.deepEqual(parsed.mcpServers.derate.args, ['managed-mcp'])
    assert.equal(parsed.mcpServers.derate.command, 'D:\\Synthetic folder\\合成\\derate-catalog.exe')
    assert.equal(await by('format-json').getAttribute('aria-checked'), 'true')
    assert.equal(await by('format-toml').getAttribute('aria-checked'), 'false')
    await by('format-toml').click()
    assert.equal(await by('format-json').getAttribute('aria-checked'), 'false')
    assert.equal(await by('format-toml').getAttribute('aria-checked'), 'true')
    const toml = await preview.inputValue()
    assert.equal(
      toml,
      '[mcp_servers.derate]\ncommand = ' +
        JSON.stringify(parsed.mcpServers.derate.command) +
        '\nargs = ["managed-mcp"]\n'
    )
    await by('copy').click()
    await by('notice').getByText('Template copied. Client configuration unchanged.').waitFor()
    const tryPrompt = (await by('try-prompt').innerText()).trim()
    assert.match(tryPrompt, /Buck/i)
    await by('copy-try').click()
    await by('notice')
      .getByText('Prompt copied. Paste it into your external AI client to try.')
      .waitFor()
    assert.deepEqual(await page.evaluate(() => window.__mcpClipboard), [toml, tryPrompt])
    assert.equal(
      await page
        .locator('.desktop-settings')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      true
    )
    await by('recheck').click()
    await by('reason')
      .getByText('The selected program failed signature or integrity verification.')
      .waitFor()
    assert.equal(await by('enable').isDisabled(), true)
    assert.equal(await by('step-runtime').getAttribute('data-step-state'), 'blocked')
    assert.equal(await preview.count(), 0)
    await locale.selectOption('zh-CN')
    await settings.getByRole('heading', { name: '受管 MCP', exact: true }).waitFor()
    assert.match(await by('value').innerText(), /离线电路计算/)
    assert.match(await by('try-prompt').innerText(), /Buck/)
    assert.equal(
      await page
        .locator('.desktop-settings')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      true
    )
    assert.equal(await settings.locator('input[type=checkbox]:disabled:not(:checked)').count(), 2)
    const calls = await page.evaluate(() => window.__mcpCalls)
    assert.ok(
      calls.every(([cmd, args]) =>
        cmd === 'managed_mcp_select_detected'
          ? Object.keys(args).length === 1 && typeof args.token === 'string'
          : Object.keys(args).length === 0
      )
    )
    assert.deepEqual(
      calls.map(([cmd]) => cmd),
      [
        'managed_mcp_status',
        'managed_mcp_choose_node',
        'managed_mcp_detect_nodes',
        'managed_mcp_select_detected',
        'managed_mcp_enable',
        'managed_mcp_disable',
        'managed_mcp_disable',
        'managed_mcp_template',
        'managed_mcp_recheck'
      ]
    )
    assert.deepEqual(errors, [])
    console.log(
      'PASS isolated Chromium managed MCP: search route, default off, keyboard picker cancellation, native-only readiness, enable/stop retry, JSON/TOML, page-local copy, failed recheck, bilingual, Catalog off, exact zero-argument commands'
    )
  } finally {
    await browser?.close()
    if (server.exitCode === null) {
      const stopped = new Promise((resolve) => server.once('exit', resolve))
      server.kill()
      await stopped
    }
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
