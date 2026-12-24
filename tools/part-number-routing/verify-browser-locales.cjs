const { spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const { launchBrowser } = require('../developer-cli/lib/browser.cjs')
const port = process.env.TAURI_VERIFY_LOCALES_PORT || '54321'
const base = process.env.TAURI_VERIFY_BASE_URL || 'http://127.0.0.1:' + port

async function main () {
  const server = process.env.TAURI_VERIFY_BASE_URL ? null : spawn(process.execPath, [
    'node_modules/vite/bin/vite.js', '--mode', 'tools', '--host', '127.0.0.1', '--port', port, '--strictPort'
  ], { stdio: 'ignore', windowsHide: true })
  let browser
  try {
    for(let i=0;i<100;i++){
      try { if((await fetch(base)).ok) break } catch {}
      if(i===99) throw Error('Local Vite not ready')
      await new Promise(resolve=>setTimeout(resolve,300))
    }
    const launched = await launchBrowser()
    browser = launched.browser
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const errors = []
    page.on('pageerror', e=>errors.push(e.message))
    await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort())
    await page.addInitScript(() => {
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1, unregisterCallback: () => {},
        invoke: async cmd => {
          if (cmd === 'plugin:app|version') return 'browser-bridge'
          if (cmd === 'diagnostics_status') return true
          if (cmd === 'diagnostics_export') return 'exported'
          if (cmd === 'catalog_local_hold') return 'fixture-empty-lease'
          if (cmd === 'catalog_local_summary') return {
            protocolVersion: 'derate.catalog/1.0', generation: 0, snapshotKey: 'fixture-empty',
            mounts: [], history: [], counts: { draft: 0, verified: 0, tombstone: 0 }
          }
          return null
        }
      }
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: ()=>{} }
    })
    const uri=base+'/tools/part-number-routing/workbench.html?route='+encodeURIComponent('/tools/settings')
    page.setDefaultTimeout(120000)
    await page.goto(uri, {waitUntil: 'commit', timeout: 120000})
    const locale=page.locator('#desktop-locale')
    await locale.waitFor()
    assert.equal(await locale.inputValue(),'zh-CN')
    await locale.selectOption('en-US')
    assert.equal(await page.locator('html').getAttribute('lang'),'en-US')
    const settingsNav = page.getByRole('button', { name: 'Settings', exact: true })
    await settingsNav.waitFor()
    assert.equal(await settingsNav.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    assert.equal(await page.locator('.desktop-settings').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    await page.keyboard.press('Control+k')
    const query = page.getByPlaceholder('Search tools by name or description (Ctrl+K)')
    await query.fill('Buck calculator')
    await page.getByText('Buck calculator', {exact:true}).waitFor()
    await page.keyboard.press('Escape')
    await page.getByTestId('settings-nav-diagnostics').click()
    await page.getByRole('heading',{name:'Diagnostics',exact:true}).waitFor()
    await page.getByRole('button',{name:'Export diagnostics',exact:true}).click()
    await page.getByText('Diagnostics saved',{exact:true}).waitFor()
    await page.setViewportSize({width: 1080, height: 720})
    assert.equal(await page.locator('.desktop-settings').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    await page.reload({waitUntil: 'commit', timeout: 120000})
    await locale.waitFor()
    assert.equal(await locale.inputValue(),'en-US')
    async function runSmartSearch() {
      const link = base + '/tools/part-number-routing/workbench.html?route=' + encodeURIComponent('/tools/part-number/selector?view=smart')
      await page.goto(link, { waitUntil: 'commit' })
      await page.waitForFunction(() => window.__wbReady === true)
      const view = page.getByTestId('material-view-smart')
      await view.getByTestId('smart-intent-fuzzy').click()
      await view.getByTestId('smart-fuzzy-cat-resistor').click()
      const input = view.getByRole('textbox').first()
      await input.fill('10kΩ 0603')
      await view.getByRole('button', { name: /^(?:搜索|Search)$/ }).click()
      const candidate = view.getByText('GR0603F10KT5G00', { exact: true }).first()
      await candidate.waitFor({ timeout: 20000 }).catch(async error => {
        throw new Error(`${error.message}\nVisible search: ${(await view.innerText()).slice(-1200)}`)
      })
      return candidate.innerText()
    }
    const englishSearch = await runSmartSearch()
    await page.goto(uri, {waitUntil: 'commit', timeout: 120000})
    await locale.waitFor()
    await locale.selectOption('zh-CN')
    const chineseSearch = await runSmartSearch()
    assert.equal(englishSearch, 'GR0603F10KT5G00')
    assert.equal(englishSearch, chineseSearch)
    await page.goto(uri, {waitUntil: 'commit', timeout: 120000})
    await locale.waitFor()
    await page.getByTestId('settings-nav-diagnostics').click()
    await page.getByRole('heading',{name:'诊断信息',exact:true}).waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'),'zh-CN')
    assert.deepEqual(errors,[])
    console.log('PASS isolated Chromium: default zh, en switch, accessible nav and English search, 1440/1080 settings fit, diagnostics export notification, persistence across reload, zh restore')
  } finally {
    await browser?.close()
    server?.kill()
  }
}
main().catch(e=>{ console.error(e); process.exitCode=1 })
