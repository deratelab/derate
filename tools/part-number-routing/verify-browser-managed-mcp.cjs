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
        observedSessions: 0,
        catalogAvailable: false
      }
      const ready = {
        ...initial,
        state: 'disabled',
        nodeSelected: true,
        canEnable: true,
        source: 'official-node',
        version: '24.24.0',
        architecture: 'x64'
      }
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
    await by('choose').focus()
    await page.keyboard.press('Enter')
    await by('notice').getByText('Selection cancelled. Configuration unchanged.').waitFor()
    await by('choose').click()
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="managed-mcp-enable"]')?.disabled
    )
    await by('enable').click()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="managed-mcp-status"]')?.textContent?.trim() ===
        'Enabled'
    )
    await by('disable').click()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="managed-mcp-disable"]')?.textContent?.trim() ===
        'Retry stop'
    )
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
    await page.locator('#mcp-template-format').selectOption('toml')
    const toml = await preview.inputValue()
    assert.equal(
      toml,
      '[mcp_servers.derate]\ncommand = ' +
        JSON.stringify(parsed.mcpServers.derate.command) +
        '\nargs = ["managed-mcp"]\n'
    )
    await by('copy').click()
    await by('notice').getByText('Template copied. Client configuration unchanged.').waitFor()
    assert.deepEqual(await page.evaluate(() => window.__mcpClipboard), [toml])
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
    assert.equal(await preview.count(), 0)
    await locale.selectOption('zh-CN')
    await settings.getByRole('heading', { name: '受管 MCP', exact: true }).waitFor()
    assert.equal(await settings.locator('input[type=checkbox]:disabled:not(:checked)').count(), 2)
    const calls = await page.evaluate(() => window.__mcpCalls)
    assert.ok(calls.every(([, args]) => Object.keys(args).length === 0))
    assert.deepEqual(
      calls.map(([cmd]) => cmd),
      [
        'managed_mcp_status',
        'managed_mcp_choose_node',
        'managed_mcp_choose_node',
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
