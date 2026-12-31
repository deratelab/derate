const assert = require('node:assert/strict')
const { test, receiptDirectory } = require('./fixtures')
const fs = require('node:fs')
const path = require('node:path')

test('locales: mounted language/theme switching, keyboard, search and BOM', async ({ page, baseURL: base, tauriMock }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const errors = []
    page.on('pageerror', e=>errors.push(e.message))
    await tauriMock(() => {
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: ()=>{} }
      return {

        transformCallback: () => 1, unregisterCallback: () => {},
        invoke: async cmd => {
          if (cmd === 'plugin:app|version') return 'browser-bridge'
          if (cmd === 'diagnostics_status') return true
          if (cmd === 'diagnostics_export') return 'exported'
          if (cmd === 'catalog_local_hold') return 'fixture-empty-lease'
          if (cmd === 'catalog_local_summary') return {
            protocolVersion: 'derate.catalog/1.0', generation: 0, snapshotKey: 'fixture-empty', projectionBytes: 0,
            mounts: [], history: [], counts: { draft: 0, verified: 0, tombstone: 0 }
          }
          return null
        }
      }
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
    page.setDefaultTimeout(30_000)
    const matrix = []
    const cases = [
      { name: 'buck-design', route: '/tools/circuit-calc/buck', input: 'input[data-field="vin"]', reading: '[data-testid="converter-results"] [data-result="duty"] dd:first-of-type', title: '[data-testid="converter-results"] [data-result="duty"] dt', error: 'converter-validity-error' },
      { name: 'boost-design', route: '/tools/circuit-calc/boost', input: 'input[data-field="vinMin"]', reading: '[data-testid="converter-results"] [data-result="duty"] dd:first-of-type', title: '[data-testid="converter-results"] [data-result="duty"] dt', error: 'converter-validity-error' },
      { name: 'buck-ripple', route: '/tools/circuit-calc/buck?mode=ripple', input: '[data-field="vin"] .input-number input' },
      { name: 'boost-ripple', route: '/tools/circuit-calc/boost?mode=ripple', input: '[data-field="vin"] .input-number input' },
      { name: 'ldo-fixed', route: '/tools/circuit-calc/ldo', input: 'input[data-field="vin"]', reading: '[data-testid="ldo-readouts"] [data-result="power"] dd:first-of-type', title: '[data-testid="ldo-readouts"] [data-result="power"] dt' },
      { name: 'ldo-adjustable', route: '/tools/circuit-calc/ldo', setup: 'ldo-mode-adjustable', input: 'input[data-field="vin"]', reading: '[data-testid="ldo-readouts"] [data-result="power"] dd:first-of-type', title: '[data-testid="ldo-readouts"] [data-result="power"] dt' },
      { name: 'rc-snubber', route: '/tools/circuit-calc/rc-snubber', input: '[data-field="fr"] .input-number input' },
      { name: 'lc-filter', route: '/tools/circuit-calc/lc-filter', input: '[data-field="l"] .input-number input', reading: '[data-result="f0"]', title: '[data-result="f0"] >> xpath=preceding-sibling::dt' },
      { name: 'class-d', route: '/tools/circuit-calc/class-d-lc', input: '.design input', reading: '[data-result="natural-frequency"]', title: '[data-result="natural-frequency"] >> xpath=preceding-sibling::dt', errorSelector: '.error[role="alert"]' },
      { name: 'resistor-divider', route: '/tools/circuit-calc/resistor-network', input: 'input[data-field="vin"]' },
      { name: 'resistor-limit', route: '/tools/circuit-calc/resistor-network', setup: 'rn-mode-limit', input: 'input[data-field="vSupply"]', button: 'rn-adopt-limit' },
      { name: 'resistor-sense', route: '/tools/circuit-calc/resistor-network', setup: 'rn-mode-sense', input: 'input[data-field="vSenseTarget"]', button: 'rn-adopt-sense' }
    ]
    const openCalculator = route => page.goto(base + '/tools/part-number-routing/workbench.html?route=' + encodeURIComponent(route), {waitUntil:'commit'})
    for (const item of cases) {
      await test.step('mounted calculator: ' + item.name, async () => {
        await openCalculator(item.route)
        await setAppearance('zh-CN','light')
        if (item.setup) await page.getByTestId(item.setup).click()
        const field = page.locator(item.input).first()
        await field.waitFor()
        const original = await field.inputValue()
        const edited = /^\d+(?:\.\d+)?$/.test(original) ? original + (original.includes('.') ? '00' : '.00') : original
        await field.fill(edited)
        const value = page.locator(item.reading || '.calc-result-panel .result-value-copy').first()
        const title = page.locator(item.title || '.calc-result-panel .result-group-title').first()
        await value.waitFor()
        const expected = await value.innerText()
        const label = await title.innerText()
        assert.ok(expected && expected !== '—', item.name)
        const adopt = item.button ? page.getByTestId(item.button) : null
        const adoptZh = adopt ? await adopt.innerText() : ''
        await field.focus()
        for (const language of ['zh-CN','en-US']) for (const mode of ['light','dark']) {
          await setAppearance(language,mode)
          await page.waitForFunction(lang => document.documentElement.lang === lang, language)
          assert.equal(await field.inputValue(), edited, item.name)
          assert.equal(await field.evaluate(el => el === document.activeElement), true, item.name)
          assert.equal(await value.innerText(), expected, item.name)
          assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), mode === 'dark')
          if (language === 'en-US') {
            assert.notEqual(await title.innerText(), label, item.name)
            assert.doesNotMatch(await page.locator('.calculator-page').innerText(), /[\u4e00-\u9fff]/, item.name)
            if (adopt) {
              assert.notEqual(await adopt.innerText(), adoptZh, item.name)
              assert.match(await adopt.innerText(), /^Use E(?:24|96) standard value/)
            }
          } else if (adopt) {
            assert.equal(await adopt.innerText(), adoptZh)
          }
        }
        const error = item.errorSelector ? page.locator(item.errorSelector) : page.getByTestId(item.error || 'calculator-validity-error')
        await field.fill('-')
        await error.waitFor()
        const englishError = await error.innerText()
        assert.ok(englishError, item.name)
        assert.doesNotMatch(englishError, /[\u4e00-\u9fff]/, item.name)
        await setAppearance('zh-CN','dark')
        assert.notEqual(await error.innerText(), englishError, item.name)
        assert.equal(await field.inputValue(), '-', item.name)
        assert.equal(await field.evaluate(el => el === document.activeElement), true, item.name)
        await field.fill(edited)
        await error.waitFor({ state: 'hidden' })
        await value.waitFor()
        assert.equal(await value.innerText(), expected, item.name)
        matrix.push({ entry: item.name, value: expected, ok: true })
        console.log('PASS calculator locale matrix', item.name)
      })
    }

    const sessions = () => page.evaluate(async () => {
      const { getActiveCalculatorLinkage } = await import('/src/features/materials/calculator-linkage.ts')
      const s = getActiveCalculatorLinkage()
      return s && { id: s.id, calculatorId: s.calculatorId, slotKey: s.slotKey, formFields: s.formFields, consumed: s.consumed }
    })
    // The other six production handoff producers must each provide localized
    // presentation without rewriting the session ID, category or preset data.
    const producerLinks = [
      ['converter', '/tools/circuit-calc/buck', 'converter-quick-link-l'],
      ['ldo', '/tools/circuit-calc/ldo', 'ldo-link-cin'],
      ['resistor', '/tools/circuit-calc/resistor-network', 'rn-link-r1'],
      ['lc', '/tools/circuit-calc/lc-filter', 'lc-link-l'],
      ['class-d', '/tools/circuit-calc/class-d-lc', 'classd-link-cbtl'],
      ['rc', '/tools/circuit-calc/rc-snubber', 'snubber-link-rs']
    ]
    for (const [name, route, control] of producerLinks) {
      await test.step('real linkage producer: ' + name, async () => {
        await openCalculator(route)
        await setAppearance('zh-CN','light')
        await page.getByTestId(control).click()
        const activeBanner = page.getByTestId('calculator-linkage-banner')
        await activeBanner.waitFor()
        await page.waitForFunction(async () => (await import('/src/features/materials/calculator-linkage.ts')).getActiveCalculatorLinkage()?.consumed === true)
        const initial = await sessions()
        const chinese = await activeBanner.innerText()
        await setAppearance('en-US','dark')
        const english = await activeBanner.innerText()
        assert.notEqual(english, chinese, name)
        assert.doesNotMatch(english, /[\u4e00-\u9fff]/, name)
        assert.deepEqual(await sessions(), initial, name)
        await setAppearance('zh-CN','light')
        assert.equal(await activeBanner.innerText(), chinese, name)
        assert.deepEqual(await sessions(), initial, name)
        await page.getByTestId('linkage-return-calculator').click()
        await page.waitForFunction(expected => location.pathname === expected, route)
        matrix.push({entry:'linkage-producer-' + name,ok:true})
        console.log('PASS calculator linkage producer', name)
      })
    }

    // A cross-topology preset must use current-language confirm/cancel copy and
    // cancel preserves the current draft; confirm restores the exact other topology.
    const clickPreset = async action => {
      await page.getByTestId('calc-preset-menu-trigger').click()
      await page.getByTestId('calc-preset-' + action).click()
    }
    await openCalculator('/tools/circuit-calc/boost?mode=ripple')
    await page.getByTestId('ripple-workbench-boost').waitFor()
    const boostCout = page.locator('[data-field="cout"] .input-number input')
    const caps = page.locator('[data-field="numCaps"] .input-number input')
    await boostCout.fill('10')
    await caps.fill('2')
    await clickPreset('save')
    const preset = await page.evaluate(() => localStorage.getItem('calc-preset:Tool_ripple-estimator'))
    assert.equal(JSON.parse(preset).values.cout, 10)
    await openCalculator('/tools/circuit-calc/buck?mode=ripple')
    await page.getByTestId('ripple-workbench-buck').waitFor()
    const buckVin = page.locator('[data-field="vin"] .input-number input')
    await buckVin.fill('16')
    await setAppearance('en-US','light')
    await clickPreset('restore')
    const dialog = page.getByRole('dialog', { name: 'Switch topology and restore preset' })
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /This preset belongs to Boost/)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.equal(await buckVin.inputValue(), '16')
    assert.equal(await page.evaluate(() => location.pathname + location.search), '/tools/circuit-calc/buck?mode=ripple')
    await clickPreset('restore')
    await dialog.getByRole('button', { name: 'Switch and restore', exact: true }).click()
    await page.getByTestId('ripple-workbench-boost').waitFor()
    assert.equal(await boostCout.inputValue(), '10')
    assert.equal(await caps.inputValue(), '2')
    assert.equal(await page.evaluate(() => localStorage.getItem('calc-preset:Tool_ripple-estimator')), preset)
    matrix.push({entry:'cross-topology-preset-cancel-and-restore',ok:true})
    console.log('PASS cross-topology preset cancel and restore')

    // Real calculator-to-material handoff, same session/fields, actual rule candidate
    // selected in English and restored to the original topology. Catalog failure is
    // injected only at the synthetic native IPC boundary, then recovered.
    await setAppearance('zh-CN','light')
    await page.getByTestId('ripple-link-cout').click()
    const banner = page.getByTestId('calculator-linkage-banner')
    const spec = page.getByTestId('material-view-spec')
    await banner.waitFor()
    const zhBanner = await banner.innerText()
    assert.match(zhBanner, /输出电容 Cout/)
    const capacitance = spec.getByPlaceholder('如 100nF / 10uF / 100pF')
    assert.equal(await capacitance.inputValue(), '10')
    assert.equal(await page.locator('[data-quantity-field="capacitance"] select').inputValue(), 'μF')
    await spec.locator('.el-form-item').filter({ hasText: '封装' }).locator('.el-select__wrapper').click()
    await page.getByRole('option', { name: '0805', exact: true }).click()
    await spec.getByRole('button', { name: '匹配选型', exact: true }).click()
    await spec.getByTestId('candidate-results').locator('tbody tr').first().waitFor()
    const row = spec.getByTestId('candidate-results').locator('tbody tr').first()
    const mpn = await row.locator('.pn-cell').innerText()
    const originalSession = await sessions()
    await setAppearance('en-US','dark')
    assert.notEqual(await banner.innerText(), zhBanner)
    assert.match(await banner.innerText(), /Output capacitor Cout/)
    assert.match(await banner.innerText(), /10uF/)
    assert.doesNotMatch(await banner.innerText(), /[\u4e00-\u9fff]/)
    assert.deepEqual(await sessions(), originalSession)
    assert.equal(await row.locator('.pn-cell').innerText(), mpn)
    await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      window.__p2OriginalInvoke = invoke
      window.__TAURI_INTERNALS__.invoke = (cmd,args) => cmd === 'catalog_local_summary'
        ? Promise.reject({ code:'catalog-profile-in-use' }) : invoke(cmd,args)
      await (await import('/src/features/catalog/index.ts')).getCatalogApplication().loadFacts(true).catch(() => {})
    })
    await spec.getByTestId('candidate-bring-back').first().click()
    await page.getByText('The component catalog changed. Refresh and match again before bringing the part back.', {exact:true}).waitFor()
    assert.deepEqual(await sessions(), originalSession)
    console.log('PASS localized reverse Catalog failure')
    await page.evaluate(async () => {
      window.__TAURI_INTERNALS__.invoke = window.__p2OriginalInvoke
      delete window.__p2OriginalInvoke
      await (await import('/src/features/catalog/index.ts')).getCatalogApplication().loadFacts(true)
    })
    await spec.getByTestId('candidate-bring-back').first().click()
    await page.getByTestId('ripple-workbench-boost').waitFor()
    const badge = page.getByTestId('bound-part-cout')
    await badge.waitFor()
    assert.equal(await page.getByTestId('bound-part-mpn-cout').innerText(), mpn)
    const trust = await page.getByTestId('bound-part-trust-cout').innerText()
    assert.equal(await caps.inputValue(), '2')
    await setAppearance('zh-CN','light')
    assert.notEqual(await page.getByTestId('bound-part-trust-cout').innerText(), trust)
    assert.equal(await page.getByTestId('bound-part-mpn-cout').innerText(), mpn)
    await boostCout.fill('11')
    const note = page.getByTestId('bound-part-decoupled-cout')
    await note.waitFor()
    const zhNote = await note.innerText()
    await setAppearance('en-US','dark')
    assert.notEqual(await note.innerText(), zhNote)
    assert.doesNotMatch(await note.innerText(), /[\u4e00-\u9fff]/)
    assert.equal(await boostCout.inputValue(), '11')
    matrix.push({entry:'linkage-live-locale-catalog-failure-recovery-and-decoupling',partNumber:mpn,ok:true})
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
    await bom.getByRole('button', {name:'格式与示例'}).click()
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
    fs.writeFileSync(path.join(receiptDirectory(testInfo), 'browser-locales-receipt.json'), JSON.stringify({ verdict: 'PASS', cases: [{ entry: 'mounted-locale-theme-keyboard-search-and-bom', ok: true }, ...matrix], pageErrors: errors }, null, 2))
    console.log('PASS isolated Chromium: default zh, zh/en x light/dark and focus, en switch, accessible nav and English search, 1440/1080 settings fit, diagnostics export notification, persistence across reload, zh restore')
})


test('locales: preset active-field gates, hidden drafts and native unit rollback', async ({ page, baseURL: base, tauriMock }, testInfo) => {
  test.setTimeout(120_000)
  page.setDefaultTimeout(30_000)
  const errors = []
  const cases = []
  page.on('pageerror', e => errors.push(e.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await tauriMock(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    return { invoke: async cmd => {
      if (cmd === 'plugin:app|version') return 'browser-bridge'
      if (cmd === 'catalog_local_hold') return 'fixture-empty-lease'
      if (cmd === 'catalog_local_summary') return {
        protocolVersion: 'derate.catalog/1.0', generation: 0, snapshotKey: 'fixture-empty', projectionBytes: 0,
        mounts: [], history: [], counts: { draft: 0, verified: 0, tombstone: 0 }
      }
      return null
    } }
  })
  const open = async route => {
    await page.goto(base + '/tools/part-number-routing/workbench.html?route=' + encodeURIComponent(route), { waitUntil: 'commit' })
    await page.getByTestId('calc-preset-menu-trigger').waitFor()
    await page.evaluate(async () => {
      const { setLocale } = await import('/src/composables/useLocale.ts')
      setLocale('en-US')
    })
    assert.equal(await page.locator('html').getAttribute('lang'), 'en-US')
  }
  const preset = async action => {
    await page.getByTestId('calc-preset-menu-trigger').click()
    await page.getByTestId('calc-preset-' + action).click()
  }
  const keys = () => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('calc-preset:')))
  const stored = key => page.evaluate(key => localStorage.getItem(key), key)
  const initialPreset = async () => {
    const before = await keys()
    await preset('save')
    const added = (await keys()).filter(key => !before.includes(key))
    assert.equal(added.length, 1)
    return { key: added[0], raw: await stored(added[0]) }
  }
  const field = key => page.locator('input[data-field="' + key + '"]')
  const unitRoundTrip = async (input, select, original, previousScale, nextScale, result) => {
    await input.fill('1e-')
    await select.selectOption(String(nextScale))
    assert.equal(await input.inputValue(), '1e-')
    assert.equal(Number(await select.inputValue()), previousScale)
    await input.fill(String(original))
    await result.waitFor()
    const before = await result.innerText()
    await select.selectOption(String(nextScale))
    assert.equal(Number(await select.inputValue()), nextScale)
    assert.ok(Math.abs(Number(await input.inputValue()) - original * previousScale / nextScale) <= Math.abs(original * previousScale / nextScale) * 1e-13)
    await select.selectOption(String(previousScale))
    assert.equal(Number(await select.inputValue()), previousScale)
    assert.ok(Math.abs(Number(await input.inputValue()) - original) <= Math.abs(original) * 1e-13)
    assert.equal(await result.innerText(), before)
  }
  await test.step('LDO active Vfb gates and hidden save/restore', async () => {
    await open('/tools/circuit-calc/ldo')
    const initial = await initialPreset()
    for (const value of ['', '1e-', '0', '-1']) {
      await field('vfb').fill(value)
      await preset('save')
      assert.equal(await stored(initial.key), initial.raw)
      const error = page.locator('.el-message--error').last()
      await error.waitFor()
      assert.match(await error.innerText(), /Vfb/)
      assert.doesNotMatch(await error.innerText(), /[\u4e00-\u9fff]/)
    }
    await page.getByTestId('ldo-mode-fixed').click()
    await field('vin').fill('9')
    await preset('save')
    const fixed = JSON.parse(await stored(initial.key))
    assert.deepEqual([fixed.values.mode, fixed.values.vin, fixed.values.vfb], ['fixed', 9, 0.8])
    await page.getByTestId('ldo-mode-adjustable').click()
    assert.equal(await field('vfb').inputValue(), '-1')
    await page.getByTestId('calculator-validity-error').waitFor()
    await preset('restore')
    await page.getByTestId('ldo-mode-adjustable').click()
    assert.equal(await field('vfb').inputValue(), '0.8')
    await unitRoundTrip(field('iout'), page.getByRole('combobox', { name: 'Load current unit' }),
      123.456789, 0.001, 1, page.getByTestId('ldo-readouts'))
    cases.push({ entry: 'ldo-active-vfb-hidden-save-restore-and-current-unit', ok: true })
  })
  await test.step('resistor limit hidden draft and legal zero', async () => {
    await open('/tools/circuit-calc/resistor-network')
    await page.getByTestId('rn-mode-limit').click()
    const initial = await initialPreset()
    await field('vForward').fill('8')
    await preset('save')
    assert.equal(await stored(initial.key), initial.raw)
    await page.getByTestId('rn-mode-sense').click()
    await preset('save')
    const hidden = JSON.parse(await stored(initial.key))
    assert.equal(hidden.values.mode, 'current-sense')
    assert.equal(hidden.values.vForward, 2)
    await page.getByTestId('rn-mode-limit').click()
    assert.equal(await field('vForward').inputValue(), '8')
    await page.getByTestId('calculator-validity-error').waitFor()
    await preset('restore')
    await page.getByTestId('rn-mode-limit').click()
    assert.equal(await field('vForward').inputValue(), '2')
    await field('vForward').fill('0')
    await preset('save')
    assert.equal(JSON.parse(await stored(initial.key)).values.vForward, 0)
    await page.getByTestId('rn-mode-divider').click()
    await unitRoundTrip(field('r1'), page.getByRole('combobox', { name: 'R1 unit' }),
      1.23456789, 1000, 1, page.locator('.rn-result-section'))
    cases.push({ entry: 'resistor-mode-hidden-save-restore-zero-and-resistance-unit', ok: true })
  })
  await test.step('Class-D mutually visible components and restore', async () => {
    await open('/tools/circuit-calc/class-d-lc')
    const topology = page.getByRole('combobox', { name: 'Output filter topology' })
    await topology.selectOption('hybrid')
    const initial = await initialPreset()
    const cg = page.getByRole('textbox', { name: 'Actual shunt capacitance' })
    const cbtl = page.getByRole('textbox', { name: 'Actual differential capacitance' })
    await cg.fill('0')
    await preset('save')
    assert.equal(await stored(initial.key), initial.raw)
    await topology.selectOption('differential')
    await preset('save')
    assert.equal(JSON.parse(await stored(initial.key)).values.cg, 0.703)
    await topology.selectOption('hybrid')
    assert.equal(await cg.inputValue(), '0')
    await preset('restore')
    await topology.selectOption('hybrid')
    assert.equal(await cg.inputValue(), '0.703')
    await cbtl.fill('1e-')
    const baseline = await stored(initial.key)
    await preset('save')
    assert.equal(await stored(initial.key), baseline)
    await topology.selectOption('ground')
    await preset('save')
    assert.equal(JSON.parse(await stored(initial.key)).values.cbtl, 0.68)
    await topology.selectOption('hybrid')
    assert.equal(await cbtl.inputValue(), '1e-')
    await preset('restore')
    await topology.selectOption('hybrid')
    assert.equal(await cbtl.inputValue(), '0.68')
    cases.push({ entry: 'class-d-active-cg-cbtl-hidden-save-restore', ok: true })
  })
  await test.step('Converter native unit rollback in operating and component fields', async () => {
    await open('/tools/circuit-calc/buck')
    await unitRoundTrip(field('fsw'), page.getByRole('combobox', { name: 'Switching frequency unit' }),
      123.456789, 1000, 1, page.getByTestId('converter-results'))
    await page.locator('[data-part="l"]').click()
    const value = field('l')
    const select = page.locator('.part-editor select').first()
    await value.fill('1e-')
    await select.selectOption('0.001')
    assert.equal(await value.inputValue(), '1e-')
    assert.equal(Number(await select.inputValue()), 1e-6)
    await value.fill('15.12345678')
    await select.selectOption('0.001')
    assert.ok(Math.abs(Number(await value.inputValue()) - 0.01512345678) < 1e-14)
    await select.selectOption('0.000001')
    assert.ok(Math.abs(Number(await value.inputValue()) - 15.12345678) < 1e-11)
    cases.push({ entry: 'converter-operating-and-component-native-unit-rollback', ok: true })
  })
  assert.deepEqual(errors, [])
  fs.writeFileSync(path.join(receiptDirectory(testInfo), 'browser-preset-receipt.json'), JSON.stringify({ verdict: 'PASS', cases, pageErrors: errors }, null, 2))
})

test('locales: radio modes and manual material tabs preserve drafts with keyboard and visible focus', async ({
  page,
  baseURL: base,
  tauriMock
}, testInfo) => {
  test.setTimeout(180_000)
  page.setDefaultTimeout(30_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await tauriMock(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    return {
      transformCallback: () => 1,
      unregisterCallback() {},
      invoke: async (command) => {
        if (command === 'plugin:app|version') return 'browser-bridge'
        if (command === 'catalog_local_summary')
          return {
            protocolVersion: 'derate.catalog/1.0',
            generation: 0,
            snapshotKey: 'fixture-empty', projectionBytes: 0,
            mounts: [],
            history: [],
            counts: { draft: 0, verified: 0, tombstone: 0 }
          }
        if (command === 'catalog_local_hold') return 'fixture-empty-lease'
        return null
      }
    }
  })
  const open = async (route) => {
    await page.goto(
      base + '/tools/part-number-routing/workbench.html?route=' + encodeURIComponent(route),
      { waitUntil: 'commit' }
    )
    await page.waitForFunction(() => window.__wbReady === true)
  }
  const appearance = async (language, mode) => {
    await page.evaluate(
      async ({ language, mode }) => {
        const { setLocale } = await import('/src/composables/useLocale.ts')
        const { setTheme } = await import('/src/composables/useDesktopTheme.ts')
        setLocale(language)
        setTheme(mode)
      },
      { language, mode }
    )
    assert.equal(await page.locator('html').getAttribute('lang'), language)
    assert.equal(
      await page.locator('html').evaluate((el) => el.classList.contains('dark')),
      mode === 'dark'
    )
  }
  const focusVisible = async (button, inset = false) => {
    const style = await button.evaluate((el, inside) => {
      const s = getComputedStyle(el)
      const rgb = (color) => (color.match(/[\d.]+/g) ?? []).map(Number)
      let ancestor = inside ? el : el.parentElement
      let background = 'rgb(255, 255, 255)'
      while (ancestor) {
        const color = getComputedStyle(ancestor).backgroundColor
        if ((rgb(color)[3] ?? 1) > 0) {
          background = color
          break
        }
        ancestor = ancestor.parentElement
      }
      const luminance = (color) =>
        rgb(color)
          .slice(0, 3)
          .map((c) => c / 255)
          .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
          .reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0)
      const contrast = (first, second) => {
        const levels = [luminance(first), luminance(second)].sort((a, b) => a - b)
        return (levels[1] + 0.05) / (levels[0] + 0.05)
      }
      return {
        focus: document.activeElement === el && el.matches(':focus-visible'),
        outline: s.outlineStyle,
        width: parseFloat(s.outlineWidth),
        offset: parseFloat(s.outlineOffset),
        color: s.outlineColor,
        background,
        contrast: contrast(s.outlineColor, background),
        textContrast: contrast(s.color, background)
      }
    }, inset)
    assert.equal(style.focus, true)
    assert.equal(style.outline, 'solid')
    assert.ok(style.width >= 2)
    assert.ok(style.contrast >= 3, 'actual keyboard focus contrast: ' + JSON.stringify(style))
    if (inset) {
      assert.ok(style.offset < 0, 'clipped radio group needs inset focus')
      assert.ok(style.textContrast >= 4.5, 'selected mode label contrast: ' + JSON.stringify(style))
    }
    return style
  }
  const oneEntry = async (group, attribute, index) => {
    const buttons = await group
      .locator('button')
      .evaluateAll(
        (elements, attr) =>
          elements.map((el) => ({ tab: el.tabIndex, selected: el.getAttribute(attr) })),
        attribute
      )
    assert.deepEqual(
      buttons.map((b) => b.tab),
      buttons.map((_, i) => (i === index ? 0 : -1))
    )
    return buttons.map((b) => b.selected)
  }
  const compositionKey = async (button, key, ctrlKey = false) => {
    // Playwright cannot activate an OS IME in a headless browser. Dispatch the
    // actual composing KeyboardEvent to the mounted DOM and check that it is
    // allowed to continue instead of being interpreted as group navigation.
    const accepted = await button.evaluate(
      (el, init) => el.dispatchEvent(new KeyboardEvent('keydown', {
        ...init, isComposing: true, bubbles: true, cancelable: true
      })),
      { key, ctrlKey }
    )
    assert.equal(accepted, true)
  }
  const liveLanguage = async (group, focused, language, mode, attribute, index, expected) => {
    const labels = await group.getByRole('radio').allInnerTexts()
    await appearance(language === 'en-US' ? 'zh-CN' : 'en-US', mode)
    assert.notDeepEqual(await group.getByRole('radio').allInnerTexts(), labels)
    assert.deepEqual(await oneEntry(group, attribute, index), expected)
    assert.equal(await focused.evaluate(el => el === document.activeElement), true)
    await appearance(language, mode)
    assert.deepEqual(await group.getByRole('radio').allInnerTexts(), labels)
    assert.deepEqual(await oneEntry(group, attribute, index), expected)
    assert.equal(await focused.evaluate(el => el === document.activeElement), true)
  }
  const cases = []
  for (const language of ['zh-CN', 'en-US'])
    for (const mode of ['light', 'dark']) {
      await open('/tools/circuit-calc/ldo')
      await appearance(language, mode)
      const ldo = page.locator('.mode-switch[role="radiogroup"]')
      const ldoLabels =
        language === 'zh-CN'
          ? ['固定输出', '可调输出（FB）']
          : ['Fixed output', 'Adjustable output (FB)']
      assert.deepEqual(await ldo.getByRole('radio').allInnerTexts(), ldoLabels)
      const adjustable = ldo.getByRole('radio', { name: ldoLabels[1], exact: true })
      const fixed = ldo.getByRole('radio', { name: ldoLabels[0], exact: true })
      await adjustable.click()
      await page.locator('input[data-field="vfb"]').fill('1.25')
      await adjustable.focus()
      await adjustable.press('ArrowRight')
      assert.deepEqual(await oneEntry(ldo, 'aria-checked', 0), ['true', 'false'])
      const ldoFocus = await focusVisible(fixed, true)
      await fixed.press('Control+ArrowRight')
      await compositionKey(fixed, 'ArrowRight')
      await fixed.press('Space')
      await fixed.press('Enter')
      assert.deepEqual(await oneEntry(ldo, 'aria-checked', 0), ['true', 'false'])
      await liveLanguage(ldo, ldo.getByTestId('ldo-mode-fixed'), language, mode, 'aria-checked', 0, ['true','false'])
      await fixed.press('Tab')
      assert.equal(await ldo.evaluate((el) => el.contains(document.activeElement)), false)
      await page.keyboard.press('Shift+Tab')
      assert.equal(await fixed.evaluate((el) => el === document.activeElement), true)
      await fixed.press('End')
      assert.deepEqual(await oneEntry(ldo, 'aria-checked', 1), ['false', 'true'])
      assert.equal(await page.locator('input[data-field="vfb"]').inputValue(), '1.25')

      await open('/tools/circuit-calc/resistor-network')
      await appearance(language, mode)
      const resistor = page.locator('.mode-switch[role="radiogroup"]')
      const rLabels =
        language === 'zh-CN'
          ? ['分压网络', '限流电阻', '电流采样']
          : ['Voltage divider', 'Current-limiting resistor', 'Current sensing']
      assert.deepEqual(await resistor.getByRole('radio').allInnerTexts(), rLabels)
      const divider = resistor.getByRole('radio', { name: rLabels[0], exact: true })
      const sense = resistor.getByRole('radio', { name: rLabels[2], exact: true })
      await divider.click()
      await page.locator('input[data-field="vin"]').fill('9')
      await divider.focus()
      await divider.press('ArrowLeft')
      assert.deepEqual(await oneEntry(resistor, 'aria-checked', 2), ['false', 'false', 'true'])
      const resistorFocus = await focusVisible(sense, true)
      await sense.press('Home')
      assert.deepEqual(await oneEntry(resistor, 'aria-checked', 0), ['true', 'false', 'false'])
      assert.equal(await page.locator('input[data-field="vin"]').inputValue(), '9')
      await divider.press('ArrowRight')
      assert.deepEqual(await oneEntry(resistor, 'aria-checked', 1), ['false', 'true', 'false'])
      const limit = resistor.getByRole('radio', { name: rLabels[1], exact: true })
      await limit.press('Shift+ArrowRight')
      await compositionKey(limit, 'Home')
      await limit.press('Enter')
      await limit.press('Space')
      assert.deepEqual(await oneEntry(resistor, 'aria-checked', 1), ['false', 'true', 'false'])
      await liveLanguage(resistor, resistor.getByTestId('rn-mode-limit'), language, mode, 'aria-checked', 1, ['false','true','false'])
      await limit.press('Tab')
      assert.equal(await resistor.evaluate(el=>el.contains(document.activeElement)),false)
      await page.keyboard.press('Shift+Tab')
      assert.equal(await limit.evaluate(el=>el===document.activeElement),true)

      await open('/tools/part-number/selector?view=smart')
      await appearance(language, mode)
      const nav = page.locator('.ps-workspace-nav')
      const navLabels =
        language === 'zh-CN'
          ? ['智能选型', '规格匹配', 'BOM 批量匹配']
          : ['Smart selection', 'Specification matching', 'BOM batch matching']
      assert.deepEqual(await nav.getByRole('tab').allInnerTexts(), navLabels)
      const smart = nav.getByRole('tab', { name: navLabels[0], exact: true })
      const bom = nav.getByRole('tab', { name: navLabels[2], exact: true })
      const smartView = page.getByTestId('material-view-smart')
      const draft = smartView.getByRole('textbox').first()
      const intent = smartView.getByTestId('smart-intent-group')
      const fuzzy = smartView.getByTestId('smart-fuzzy-category-group')
      const parse = smartView.getByTestId('smart-parse-category-group')
      const passiveLabels = language==='zh-CN' ? ['电阻','电容 (MLCC)','电感'] : ['Resistor','Capacitor (MLCC)','Inductor']
      const intentLabels = language==='zh-CN' ? ['自动识别','品类模糊','料号解析'] : ['Auto detect','Category fuzzy search','Part number parsing']
      const parseLabels = [language==='zh-CN'?'不限品类':'Any category',...passiveLabels]
      assert.equal(await intent.getAttribute('aria-label'),language==='zh-CN'?'查询意图':'Query intent')
      assert.deepEqual(await intent.getByRole('radio').allInnerTexts(),intentLabels)
      const intentAuto=intent.getByTestId('smart-intent-auto')
      const intentFuzzy=intent.getByTestId('smart-intent-fuzzy')
      const intentParse=intent.getByTestId('smart-intent-parse')
      assert.deepEqual(await oneEntry(intent,'aria-checked',0),['true','false','false'])
      await draft.fill('keyboard draft 10kΩ')
      await compositionKey(draft,'Enter',true)
      assert.equal(await draft.inputValue(),'keyboard draft 10kΩ')
      assert.equal(await smartView.getByTestId('smart-outcome').count(),0)
      // A physical Tab from the actual text input enters the selected intent.
      await draft.press('Tab')
      assert.equal(await intentAuto.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('ArrowRight')
      assert.deepEqual(await oneEntry(intent,'aria-checked',1),['false','true','false'])
      const intentFocus=await focusVisible(intentFuzzy)
      assert.equal(await fuzzy.getAttribute('aria-label'),language==='zh-CN'?'模糊检索品类':'Fuzzy search category')
      assert.deepEqual(await fuzzy.getByRole('radio').allInnerTexts(),passiveLabels)
      assert.equal(await parse.count(),0)
      const fuzzyResistance=fuzzy.getByTestId('smart-fuzzy-cat-resistor')
      const fuzzyCap=fuzzy.getByTestId('smart-fuzzy-cat-mlcc')
      const fuzzyInd=fuzzy.getByTestId('smart-fuzzy-cat-inductor')
      assert.deepEqual(await oneEntry(fuzzy,'aria-checked',0),['true','false','false'])
      await page.keyboard.press('Tab')
      assert.equal(await fuzzyResistance.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('End')
      assert.deepEqual(await oneEntry(fuzzy,'aria-checked',2),['false','false','true'])
      const fuzzyFocus=await focusVisible(fuzzyInd)
      await page.keyboard.press('ArrowDown')
      assert.deepEqual(await oneEntry(fuzzy,'aria-checked',0),['true','false','false'])
      await page.keyboard.press('ArrowDown')
      assert.deepEqual(await oneEntry(fuzzy,'aria-checked',1),['false','true','false'])
      await draft.fill('fuzzy capacitor keyboard draft')
      await fuzzyCap.focus()
      await fuzzyCap.press('Alt+ArrowRight')
      await compositionKey(fuzzyCap,'ArrowRight')
      await fuzzyCap.press('Space')
      await fuzzyCap.press('Enter')
      assert.deepEqual(await oneEntry(fuzzy,'aria-checked',1),['false','true','false'])
      assert.deepEqual(await oneEntry(intent,'aria-checked',1),['false','true','false'])
      await liveLanguage(fuzzy,fuzzyCap,language,mode,'aria-checked',1,['false','true','false'])
      assert.equal(await draft.inputValue(),'fuzzy capacitor keyboard draft')
      await page.keyboard.press('Shift+Tab')
      assert.equal(await intentFuzzy.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('ArrowRight')
      assert.deepEqual(await oneEntry(intent,'aria-checked',2),['false','false','true'])
      assert.equal(await fuzzy.count(),0)
      assert.equal(await parse.getAttribute('aria-label'),language==='zh-CN'?'解析品类范围':'Parsing category range')
      assert.deepEqual(await parse.getByRole('radio').allInnerTexts(),parseLabels)
      const parseAuto=parse.getByTestId('smart-parse-cat-auto')
      const parseResistance=parse.getByTestId('smart-parse-cat-resistor')
      const parseInd=parse.getByTestId('smart-parse-cat-inductor')
      assert.deepEqual(await oneEntry(parse,'aria-checked',0),['true','false','false','false'])
      await intentParse.press('Tab')
      assert.equal(await parseAuto.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('ArrowUp')
      assert.deepEqual(await oneEntry(parse,'aria-checked',3),['false','false','false','true'])
      const parseFocus=await focusVisible(parseInd)
      await page.keyboard.press('Home')
      assert.deepEqual(await oneEntry(parse,'aria-checked',0),['true','false','false','false'])
      await page.keyboard.press('ArrowRight')
      assert.deepEqual(await oneEntry(parse,'aria-checked',1),['false','true','false','false'])
      await draft.fill('parse resistor keyboard draft')
      await parseResistance.focus()
      await parseResistance.press('Meta+ArrowRight')
      await compositionKey(parseResistance,'End')
      await parseResistance.press('Space')
      await parseResistance.press('Enter')
      assert.deepEqual(await oneEntry(parse,'aria-checked',1),['false','true','false','false'])
      assert.deepEqual(await oneEntry(intent,'aria-checked',2),['false','false','true'])
      await liveLanguage(parse,parseResistance,language,mode,'aria-checked',1,['false','true','false','false'])
      assert.equal(await draft.inputValue(),'parse resistor keyboard draft')
      await page.keyboard.press('Tab')
      assert.equal(await parse.evaluate(el=>el.contains(document.activeElement)),false)
      await page.keyboard.press('Shift+Tab')
      assert.equal(await parseResistance.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Shift+Tab')
      assert.equal(await intentParse.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('ArrowLeft')
      assert.deepEqual(await oneEntry(fuzzy,'aria-checked',1),['false','true','false'])
      assert.equal(await draft.inputValue(),'fuzzy capacitor keyboard draft')
      await page.keyboard.press('ArrowRight')
      assert.deepEqual(await oneEntry(parse,'aria-checked',1),['false','true','false','false'])
      assert.equal(await draft.inputValue(),'parse resistor keyboard draft')
      await page.keyboard.press('Home')
      assert.deepEqual(await oneEntry(intent,'aria-checked',0),['true','false','false'])
      assert.equal(await draft.inputValue(),'keyboard draft 10kΩ')
      assert.equal(await fuzzy.count(),0)
      assert.equal(await parse.count(),0)
      const original = await page.evaluate(() => location.search)
      await smart.focus()
      await compositionKey(smart,'ArrowLeft')
      await smart.press('Control+ArrowLeft')
      assert.deepEqual(await oneEntry(nav,'aria-selected',0),['true','false','false'])
      assert.equal(await page.evaluate(()=>location.search),original)
      await smart.press('ArrowLeft')
      assert.deepEqual(await oneEntry(nav, 'aria-selected', 2), ['true', 'false', 'false'])
      const materialFocus = await focusVisible(bom)
      assert.equal(await page.evaluate(() => location.search), original)
      assert.equal(await page.getByTestId('material-view-bom').count(), 0)
      await bom.press('Enter')
      await page.getByTestId('material-view-bom').waitFor()
      assert.equal(await bom.getAttribute('aria-selected'), 'true')
      assert.notEqual(await page.evaluate(() => location.search), original)
      await bom.press('ArrowRight')
      assert.deepEqual(await oneEntry(nav, 'aria-selected', 0), ['false', 'false', 'true'])
      await smart.press('Space')
      await draft.waitFor()
      assert.equal(await smart.getAttribute('aria-selected'), 'true')
      assert.equal(await draft.inputValue(), 'keyboard draft 10kΩ')
      assert.deepEqual(await oneEntry(nav, 'aria-selected', 0), ['true', 'false', 'false'])

      const spec=nav.getByRole('tab',{name:navLabels[1],exact:true})
      await spec.click()
      const specView=page.getByTestId('material-view-spec')
      const passive=specView.locator('.spec-category-group[role="radiogroup"]')
      const reserved=specView.getByTestId('spec-category-reserved-ics')
      assert.equal(await passive.getAttribute('aria-label'),language==='zh-CN'?'无源器件品类':'Passive components')
      assert.deepEqual(await passive.getByRole('radio').allInnerTexts(),passiveLabels)
      assert.deepEqual(await oneEntry(passive,'aria-checked',0),['true','false','false'])
      assert.equal(await reserved.getByRole('radio').count(),0)
      for(const key of ['mcu','charger']){
        const disabled=reserved.getByTestId('spec-category-reserved-'+key)
        assert.equal(await disabled.getAttribute('aria-disabled'),'true')
        assert.equal(await disabled.evaluate(el=>el.tabIndex),0)
        const label = await disabled.getAttribute('aria-label')
        assert.ok(label)
        const tip = page.locator('.el-popper[role="tooltip"]').filter({ hasText: label }).first()
        await disabled.hover()
        await tip.waitFor({ state: 'visible' })
        await page.mouse.move(0, 0)
        await tip.waitFor({ state: 'hidden' })
        await disabled.focus()
        await tip.waitFor({ state: 'visible' })
        await page.keyboard.press('Enter')
        await page.keyboard.press('Space')
        assert.ok(await tip.isVisible())
        await disabled.blur()
        await tip.waitFor({ state: 'hidden' })
        assert.equal(await specView.getByTestId('power-spec-panel').count(),0)
        assert.deepEqual(await oneEntry(passive,'aria-checked',0),['true','false','false'])
      }
      const dcdc=reserved.getByTestId('spec-category-reserved-dcdc')
      const powerLdo=reserved.getByTestId('spec-category-reserved-ldo')
      const resistance=passive.getByTestId('spec-category-resistor')
      const capacitor=passive.getByTestId('spec-category-mlcc')
      const inductor=passive.getByTestId('spec-category-inductor')
      await resistance.focus()
      await resistance.press('ArrowLeft')
      assert.deepEqual(await oneEntry(passive,'aria-checked',2),['false','false','true'])
      const categoryFocus=await focusVisible(inductor)
      await inductor.press('ArrowRight')
      assert.deepEqual(await oneEntry(passive,'aria-checked',0),['true','false','false'])
      await resistance.press('ArrowRight')
      assert.deepEqual(await oneEntry(passive,'aria-checked',1),['false','true','false'])
      await compositionKey(capacitor,'End')
      await capacitor.press('Control+ArrowRight')
      await liveLanguage(passive,capacitor,language,mode,'aria-checked',1,['false','true','false'])
      await capacitor.press('Tab')
      assert.equal(await dcdc.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Enter')
      await specView.getByTestId('power-spec-panel').waitFor()
      assert.equal(await dcdc.getAttribute('aria-pressed'),'true')
      assert.deepEqual(await oneEntry(passive,'aria-checked',1),['false','false','false'])
      await page.keyboard.press('Shift+Tab')
      assert.equal(await capacitor.evaluate(el=>el===document.activeElement),true)
      // Same-value activation from a power filter must reselect the passive
      // fallback, although the model value has not changed.
      await page.keyboard.press('Space')
      await specView.getByTestId('power-spec-panel').waitFor({state:'hidden'})
      assert.deepEqual(await oneEntry(passive,'aria-checked',1),['false','true','false'])
      await page.keyboard.press('Tab')
      assert.equal(await dcdc.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Tab')
      assert.equal(await powerLdo.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Tab')
      assert.equal(await reserved.getByTestId('spec-category-reserved-mcu').evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Tab')
      assert.equal(await reserved.getByTestId('spec-category-reserved-charger').evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
      assert.equal(await powerLdo.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Space')
      assert.equal(await powerLdo.getAttribute('aria-pressed'),'true')
      assert.deepEqual(await oneEntry(passive,'aria-checked',1),['false','false','false'])
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
      assert.equal(await capacitor.evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Home')
      assert.deepEqual(await oneEntry(passive,'aria-checked',0),['true','false','false'])
      await specView.getByTestId('power-spec-panel').waitFor({state:'hidden'})
      await resistance.press('End')
      assert.deepEqual(await oneEntry(passive,'aria-checked',2),['false','false','true'])
      cases.push({
        entry: 'keyboard-modes-' + language + '-' + mode,
        ok: true,
        ldoFocus,
        resistorFocus,
        materialFocus,
        intentFocus,
        fuzzyFocus,
        parseFocus,
        categoryFocus,
        checks: ['single-tab-stop','arrow-home-end-wrap','space-enter','modifier-and-composing-event','live-language-and-draft-preserved','scope-isolation','power-fallback-and-disabled-reserved','manual-tab-activation']
      })
    }
  await open('/tools/settings')
  const theme = page.locator('#desktop-theme')
  await theme.waitFor()
  await theme.selectOption('dark')
  assert.equal(await page.evaluate(() => localStorage.getItem('isDark')), 'true')
  await theme.selectOption('light')
  assert.equal(await page.evaluate(() => localStorage.getItem('isDark')), 'false')
  await page.emulateMedia({ colorScheme: 'dark' })
  await theme.selectOption('system')
  assert.equal(await page.evaluate(() => localStorage.getItem('isDark')), null)
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'))
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForFunction(() => !document.documentElement.classList.contains('dark'))
  cases.push({ entry: 'system-theme-native-media-and-legacy-boolean', ok: true })
  assert.deepEqual(errors, [])
  fs.writeFileSync(
    path.join(receiptDirectory(testInfo), 'browser-keyboard-modes-receipt.json'),
    JSON.stringify({ verdict: 'PASS', cases, pageErrors: errors }, null, 2)
  )
})

test('locales: calculator session drafts across navigation and slot return', async ({page,baseURL:base,tauriMock},testInfo)=>{
  test.setTimeout(150_000)
  page.setDefaultTimeout(30000)
  const cases=[],errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.setViewportSize({width:1440,height:900})
  await tauriMock(()=>{
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    return {invoke:async cmd=>{
      if(cmd==='plugin:app|version')return 'browser-bridge'
      if(cmd==='plugin:event|listen')return 1
      if(cmd==='catalog_local_hold')return 'fixture-empty'
      if(cmd==='catalog_local_release')return null
      if(cmd==='catalog_local_summary')return {protocolVersion:'derate.catalog/1.0',generation:0,snapshotKey:'fixture-empty',projectionBytes:0,mounts:[],history:[],counts:{draft:0,verified:0,tombstone:0}}
      return null
    }}
  })
  const root=base+'/tools/part-number-routing/workbench.html?route='
  await page.goto(root+encodeURIComponent('/tools/circuit-calc/buck'),{waitUntil:'commit'})
  await page.waitForFunction(()=>window.__wbReady===true)
  const origin=await page.evaluate(()=>performance.timeOrigin)
  const go=async route=>{
    await page.evaluate(async route=>{
      const router=document.querySelector('#app').__vue_app__.config.globalProperties.$router
      const failure=await router.push(route)
      if(failure)throw failure
    },route)
    assert.equal(await page.evaluate(()=>performance.timeOrigin),origin)
  }
  const plans=[
    ['buck-design','/tools/circuit-calc/buck','input[data-field="vin"]','converter-validity-error'],
    ['boost-design','/tools/circuit-calc/boost','input[data-field="vinMin"]','converter-validity-error'],
    ['buck-ripple','/tools/circuit-calc/buck?mode=ripple','[data-field="vin"] .input-number input','calculator-validity-error'],
    ['boost-ripple','/tools/circuit-calc/boost?mode=ripple','[data-field="vin"] .input-number input','calculator-validity-error'],
    ['lc','/tools/circuit-calc/lc-filter','[data-field="l"] .input-number input','calculator-validity-error'],
    ['rc','/tools/circuit-calc/rc-snubber','[data-field="fr"] .input-number input','calculator-validity-error'],
    ['ldo','/tools/circuit-calc/ldo','input[data-field="iout"]','calculator-validity-error'],
    ['resistor-network','/tools/circuit-calc/resistor-network','input[data-field="vin"]','calculator-validity-error'],
    ['class-d','/tools/circuit-calc/class-d-lc','input[aria-label="设计负载"]',null]
  ]
  for(const [index,[name,route,selector,error]] of plans.entries()){
    if(index>0)await go(route)
    const input=page.locator(selector)
    await input.waitFor()
    const raw=(index+1)+'e-'
    await input.fill(raw)
    await (error?page.getByTestId(error):page.locator('.error[role="alert"]')).waitFor()
    assert.equal(await input.inputValue(),raw,name)
  }
  await go('/tools/settings')
  for(const [index,[name,route,selector,error]] of plans.entries()){
    await go(route)
    const input=page.locator(selector)
    await input.waitFor()
    const raw=(index+1)+'e-'
    assert.equal(await input.inputValue(),raw,name)
    await (error?page.getByTestId(error):page.locator('.error[role="alert"]')).waitFor()
    cases.push({entry:'same-session-remount',context:name,raw,valid:false})
  }
  await go('/tools/circuit-calc/boost?mode=ripple')
  const boost=page.getByTestId('ripple-workbench-boost')
  await boost.waitFor()
  await page.getByTestId('calc-preset-menu-trigger').click()
  await page.getByTestId('calc-preset-reset').click()
  const vin=boost.locator('[data-field="vin"] .input-number input')
  await vin.fill('6.00')
  await boost.locator('[data-field="cout"] .input-number input').fill('10.000')
  await boost.getByTestId('ripple-link-cout').click()
  await page.getByTestId('calculator-linkage-banner').waitFor()
  await page.getByTestId('linkage-return-calculator').click()
  await boost.waitFor()
  assert.equal(await vin.inputValue(),'6.00')
  assert.equal(await boost.locator('[data-field="cout"] .input-number input').inputValue(),'10.000')
  cases.push({entry:'return-without-application-preserves-spelling'})
  await boost.getByTestId('ripple-link-cout').click()
  const spec=page.getByTestId('material-view-spec')
  await page.getByTestId('calculator-linkage-banner').waitFor()
  await spec.locator('.el-form-item').filter({hasText:'封装'}).locator('.el-select__wrapper').click()
  await page.getByRole('option',{name:'0805',exact:true}).click()
  await spec.getByRole('button',{name:'匹配选型',exact:true}).click()
  await spec.getByTestId('candidate-bring-back').first().waitFor()
  await spec.getByTestId('candidate-bring-back').first().click()
  await boost.waitFor()
  assert.equal(await vin.inputValue(),'6.00')
  await boost.getByTestId('bound-part-mpn-cout').waitFor()
  const bound=await boost.getByTestId('bound-part-mpn-cout').innerText()
  await boost.locator('[data-field="cout"] .input-number input').fill('11.00')
  await boost.getByTestId('bound-part-decoupled-cout').waitFor()
  await go('/tools/settings')
  await go('/tools/circuit-calc/boost?mode=ripple')
  await boost.waitFor()
  assert.equal(await vin.inputValue(),'6.00')
  assert.equal(await boost.locator('[data-field="cout"] .input-number input').inputValue(),'11.00')
  await boost.getByTestId('bound-part-decoupled-cout').waitFor()
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('calc-preset:')).length),0)
  cases.push({entry:'real-worker-slot-return-once',bound,untouched:'6.00',edited:'11.00'})
  await page.goto(root+encodeURIComponent('/tools/circuit-calc/boost?mode=ripple'),{waitUntil:'commit'})
  await page.getByTestId('ripple-workbench-boost').waitFor()
  await page.waitForFunction(()=>window.__wbReady===true)
  assert.equal(await page.locator('[data-field="vin"] .input-number input').inputValue(),'5')
  assert.equal(await page.locator('[data-field="cout"] .input-number input').inputValue(),'47')
  assert.equal(await page.getByTestId('bound-part-decoupled-cout').count(),0)
  cases.push({entry:'document-restart-clears-memory-draft'})
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-calculator-session-drafts.json'),JSON.stringify({verdict:'PASS',cases,errors},null,2))
})
