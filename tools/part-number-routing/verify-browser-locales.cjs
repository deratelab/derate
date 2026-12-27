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
    const theme = page.locator('#desktop-theme')
    for (const language of ['zh-CN','en-US']) {
      await locale.selectOption(language)
      for (const mode of ['light','dark']) {
        await theme.selectOption(mode)
        await theme.focus()
        assert.equal(await theme.evaluate(el=>el===document.activeElement),true)
        assert.equal(await page.locator('html').getAttribute('lang'),language)
        assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('dark')),mode==='dark')
        assert.equal(await page.locator('.desktop-settings').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
      }
    }
    await theme.selectOption('light')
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
    async function setAppearance(language, mode) {
      await page.evaluate(async ({ language, mode }) => {
        const { setLocale } = await import('/src/composables/useLocale.ts')
        const { setTheme } = await import('/src/composables/useDesktopTheme.ts')
        setLocale(language)
        setTheme(mode)
      }, { language, mode })
    }
    const cases = [
      { route: '/tools/circuit-calc/buck', input: '[data-field="vin"]', reading: '[data-testid="converter-results"] [data-result="duty"] dd:first-of-type', title: '[data-testid="converter-results"] [data-result="duty"] dt' },
      { route: '/tools/circuit-calc/ldo', input: '[data-field="vin"]', reading: '[data-testid="ldo-readouts"] [data-result="power"] dd:first-of-type', title: '[data-testid="ldo-readouts"] [data-result="power"] dt' },
      { route: '/tools/circuit-calc/resistor-network', input: '[data-field="vin"]', reading: '.calc-result-panel .result-value-copy', title: '.calc-result-panel .result-group-title' }
    ]
    for (const item of cases) {
      await page.goto(base + '/tools/part-number-routing/workbench.html?route=' + encodeURIComponent(item.route), {waitUntil:'commit'})
      await setAppearance('zh-CN','light')
      const field = page.locator(item.input).first()
      await field.waitFor()
      const original = await field.inputValue()
      const edited = /^\d+$/.test(original) ? original + '.00' : original
      await field.fill(edited)
      const value = page.locator(item.reading).first()
      await value.waitFor()
      const expected = await value.innerText()
      const label = await page.locator(item.title).first().innerText()
      await field.focus()
      for (const language of ['zh-CN','en-US']) for (const mode of ['light','dark']) {
        await setAppearance(language,mode)
        await page.waitForFunction(lang => document.documentElement.lang === lang, language)
        assert.equal(await field.inputValue(), edited, item.route)
        assert.equal(await field.evaluate(el => el === document.activeElement), true, item.route)
        assert.equal(await value.innerText(), expected, item.route)
        assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), mode === 'dark')
        if (language === 'en-US') assert.notEqual(await page.locator(item.title).first().innerText(), label, item.route)
      }
    }
    await page.setViewportSize({width: 1024, height: 580})
    await page.goto(base + '/tools/part-number-routing/workbench.html?route=' + encodeURIComponent('/tools/communication/serial-port'), {waitUntil:'commit'})
    const send = page.locator('.send-input').first()
    await send.waitFor()
    await send.scrollIntoViewIfNeeded()
    const sendBox = await send.boundingBox()
    assert.ok(sendBox && sendBox.y < 580 && sendBox.y + sendBox.height > 0)
    await page.goto(base + '/tools/part-number-routing/workbench.html?route=' + encodeURIComponent('/tools/part-number/selector'), {waitUntil:'commit'})
    await setAppearance('zh-CN','dark')
    await page.getByTestId('material-tab-bom').click()
    const bom = page.getByTestId('material-view-bom')
    const text = bom.getByRole('textbox', {name:'BOM 文本输入'})
    await text.fill('ORIGINAL-PART')
    await bom.getByRole('button', {name:'查看示例'}).click()
    const example = page.locator('.bom-example-row').first()
    await example.waitFor()
    const sample = await example.innerText()
    await example.focus()
    await page.keyboard.press('Enter')
    assert.equal(await text.inputValue(),'ORIGINAL-PART\n'+sample.trim())
    const upload = bom.locator('.bom-upload')
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer()
      data.items.add(new File(['synthetic'], 'synthetic.csv', {type: 'text/csv'}))
      return data
    })
    await upload.dispatchEvent('dragenter',{dataTransfer:transfer})
    assert.equal(await upload.evaluate(el=>el.classList.contains('is-dragging')),true)
    await upload.dispatchEvent('drop',{dataTransfer:transfer})
    assert.equal(await upload.evaluate(el=>el.classList.contains('is-dragging')),false)
    assert.equal(await text.inputValue(),'ORIGINAL-PART\n'+sample.trim())
    await transfer.dispose()
    assert.deepEqual(errors,[])
    console.log('PASS isolated Chromium: default zh, zh/en x light/dark and focus, en switch, accessible nav and English search, 1440/1080 settings fit, diagnostics export notification, persistence across reload, zh restore')
  } finally {
    await browser?.close()
    server?.kill()
  }
}
main().catch(e=>{ console.error(e); process.exitCode=1 })
