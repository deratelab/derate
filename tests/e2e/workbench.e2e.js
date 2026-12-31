const { switchTheme } = require('./workbench-settings.js')
// Real application and Workers; the native port alone is synthetic.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { test, receiptDirectory, browserIdentity } = require('./fixtures')
const ACTION_TIMEOUT_MS = Number(process.env.TAURI_VERIFY_ACTION_TIMEOUT_MS || 240000)
const WS = { part: '物料选型', calc: '电路计算', comm: '通讯调试' }

async function assertEmptySmartInput(smart) {
  const input = smart.getByRole('textbox').first()
  await input.waitFor()
  assert.equal(await smart.getByTestId('smart-intent-auto').getAttribute('aria-checked'), 'true')
  assert.equal(await input.inputValue(), '')
  assert.equal(await smart.getByTestId('smart-outcome').count(), 0)
}

for (const scope of ['session', 'matching-presentation', 'desktop-tools', 'files']) {
test('workbench: ' + scope, async ({ page, browser, baseURL, tauriMock }, testInfo) => {
  const BASE = baseURL + '/tools/part-number-routing/workbench.html'
  const RUN_DIR = receiptDirectory(testInfo)
  const receiptName = scope === 'session' ? 'browser-workbench-receipt.json' : 'browser-workbench-' + scope + '-receipt.json'
  const receipt = { ...browserIdentity(browser), target: 'Workbench ' + scope, cases: [] }
  await page.setViewportSize({ width: 1440, height: 1000 })
  const retiredEgress = []
  await page.route(/retired[.]example[.]test|\/v1\/(?:telemetry|feedback)(?:\/|$)/, async (route) => {
    retiredEgress.push(route.request().url())
    await route.abort()
  })
  await page.addInitScript(() => {
    window.__partbenchTelemetryConfig = {
      telemetryEndpoint: 'https://retired.example.test',
      feedbackEndpoint: 'https://retired.example.test'
    }
  })
  const diagnostics = []
  const pendingRequests = new Set()
  const fullReloads = []
  let onPreparationReload
  const navigationTrace = []
  page.on('request', (request) => pendingRequests.add(request.url()))
  page.on('requestfinished', (request) => pendingRequests.delete(request.url()))
  page.on('requestfailed', (request) => pendingRequests.delete(request.url()))
  page.on('pageerror', (error) => diagnostics.push(error.message))
  page.on('response', (response) => {
    if (
      response.status() >= 400
    ) {
      diagnostics.push(`${response.status()} ${response.url()}`)
    }
  })
  await tauriMock(() => {
    // 只替代不可用的原生边界；不替代路由、业务输出或状态栏。
    let resourceId = 0
    window.__wbWindow = []
    window.__wbSerialCalls = []
    window.__wbSaved = []
    window.__wbFeedbackExports = []
    Object.defineProperty(window, '__wbSession', {
      get() {
        return window.__wbGetSession?.()
      }
    })
    const probe = (window.__wbBusinessProbe = {
      instances: 0,
      terminated: 0,
      holdNextRun: false,
      held: null,
      events: [],
      release() {
        const held = this.held
        if (!held) throw new Error('no held business run')
        this.held = null
        held.deliver()
      }
    })
    const NativeWorker = window.Worker
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options)
        this.business = String(url).includes('/materials/worker')
        if (this.business) { probe.instances++; probe.current = this }
      }
      postMessage(message, ...transfer) {
        if (this.business && message?.protocol === 1) {
          probe.events.push({ operation: message.operation, id: message.id ?? message.run?.id })
          if (message.operation === 'page' && probe.holdNextPage) {
            probe.holdNextPage = false
            probe.heldPage = { deliver: () => super.postMessage(message, ...transfer) }
            return
          }
          if (message.operation === 'run' && probe.holdNextRun) {
            probe.holdNextRun = false
            probe.held = { deliver: () => super.postMessage(message, ...transfer) }
            return
          }
        }
        return super.postMessage(message, ...transfer)
      }
      terminate() {
        if (this.business) probe.terminated++
        return super.terminate()
      }
    }
    const nativeListeners = new Set()
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: (_event, eventId) => nativeListeners.delete(eventId)
    }
    return {

      transformCallback: () => 1,
      unregisterCallback: () => {},
      invoke: async (cmd, args) => {
        if (cmd === 'plugin:app|version') return 'browser-bridge'
        if (cmd === 'plugin:event|listen') {
          const id = ++resourceId
          nativeListeners.add(id)
          return id
        }
        if (cmd === 'plugin:event|unlisten') return null
        if (cmd === 'plugin:window|is_maximized') return false
        if (['plugin:window|minimize', 'plugin:window|toggle_maximize', 'plugin:window|close',
          'plugin:window|start_resize_dragging'].includes(cmd)) {
          window.__wbWindow.push([cmd, args])
          return null
        }
        if (cmd === 'scan_serial_ports') {
          window.__wbSerialCalls.push(cmd)
          return []
        }
        if (cmd === 'catalog_local_hold') return 'fixture-empty-lease'
        if (cmd === 'catalog_local_release') return null
        if (cmd === 'catalog_local_summary')
          return {
            protocolVersion: 'derate.catalog/1.0', generation: 0, snapshotKey: 'fixture-empty', projectionBytes: 0,
            mounts: [], history: [], counts: {draft: 0, verified: 0, tombstone: 0}
          }
        if (cmd === 'material_file_export') {
          const bytes =
            args instanceof Uint8Array
              ? Array.from(args)
              : ArrayBuffer.isView(args)
                ? Array.from(new Uint8Array(args.buffer, args.byteOffset, args.byteLength))
                : Array.isArray(args)
                  ? args
                  : []
          if (!bytes.length) throw new Error('browser-bridge: expected raw PBF1 export frame')
          window.__wbSaved.push({ frame: bytes })
          return true
        }
        if (cmd === 'close_serial_port') {
          window.__wbSerialCalls.push(cmd)
          return 'browser-bridge'
        }
        if (cmd === 'diagnostics_status') return true
        if (cmd === 'diagnostics_snapshot') {
          return '{"event":"spec","module":"spec","stage":"submit","outcome":"ok"}\n'
        }
        if (cmd === 'feedback_export') {
          if (typeof args?.payloadJson === 'string') {
            window.__wbFeedbackExports.push(args.payloadJson)
          }
          return 'exported'
        }
        throw new Error(`unsupported browser IPC: ${cmd}`)
      }
    }
  })
  const fetchRouteWithRetry = async (route, options) => {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        return await route.fetch({ ...options, maxRedirects: 0 })
      } catch (error) {
        const message = String(error?.message || error)
        if (/Target page, context or browser has been closed|already handled/i.test(message)) return null
        if (attempt === 1 && /ECONNRESET|socket hang up/i.test(message)) continue
        throw error
      }
    }
    return null
  }
  // 深链接刷新仍由真实 Router 消费当前 URL；仅用同一 host 替代静态入口文档。
  await page.route(url => url.origin === baseURL && url.pathname === '/src/features/materials/application-service.ts', async (route) => {
    const response = await fetchRouteWithRetry(route)
    if (!response) return
    const body = await response.text()
    await route.fulfill({
      response,
      body: body + '\nwindow.__wbGetSession = () => getMaterialService().workspace.current; window.__wbGetService = () => getMaterialService(); window.__wbGetCatalog = () => getCatalogApplication();\n'
    })
  })
  await page.route(url => url.origin === baseURL && url.pathname.startsWith('/tools/'), async (route) => {
    if (
      !route.request().isNavigationRequest() ||
      new URL(route.request().url()).pathname.endsWith('.html')
    )
      return route.fallback()
    const response = await fetchRouteWithRetry(route, { url: BASE })
    if (!response) return
    await route.fulfill({ response })
  })
  page.setDefaultTimeout(ACTION_TIMEOUT_MS)
  page.setDefaultNavigationTimeout(ACTION_TIMEOUT_MS)
  try {
    /** 新文档加载真实壳并导航到深链接 */
    const open = async (route) => {
      // The application entry uses top-level await; app readiness is asserted below.
      await page.goto(`${BASE}?route=${encodeURIComponent(route)}`, { waitUntil: 'commit' })
      await page.waitForFunction(() => window.__wbReady === true)
      await page.waitForSelector('.ws-sidebar')
    }
    const isActive = async (label) =>
      page
        .locator(`.ws-sidebar .ws-item[aria-label="${label}"]`)
        .evaluate((el) => el.classList.contains('ws-item--active'))
    /**
     * 依赖准备（冷缓存）：Vite 首次发现懒加载 Workspace 的依赖时会发送 full-reload，
     * 主文档重新初始化并回到原路由，导致业务导航等待超时。业务断言前先把各 Workspace
     * 入口真实加载一遍，直到一整轮不再出现 full-reload；只等环境就绪，不改业务超时/断言。
     */
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigationTrace.push({ url: frame.url() })
    })
    page.on('websocket', (socket) => {
      socket.on('framereceived', (event) => {
        const payload =
          typeof event.payload === 'string' ? event.payload : String(event.payload || '')
        if (payload.includes('full-reload')) {
          fullReloads.push(Date.now())
          onPreparationReload?.()
        }
      })
    })
    const openWhilePreparing = async (route) => {
      let ready
      try {
        ready = await Promise.race([
          new Promise((resolve) => { onPreparationReload = () => resolve(false) }),
          open(route).then(() => true)
        ])
      } finally {
        onPreparationReload = undefined
      }
      if (!ready) throw new Error('Vite full-reload while preparing ' + route)
    }
    const prepareDependencies = async ({ filesOnly = false } = {}) => {
      const prepDiagStart = diagnostics.length
      const materialRoutes = [
        '/tools/part-number/selector?view=bom',
        '/tools/part-number/selector?view=smart',
        '/tools/settings'
      ]
      const warmRoutes = filesOnly ? materialRoutes : [
        '/tools/circuit-calc/buck',
        '/tools/circuit-calc/boost',
        '/tools/circuit-calc/ldo',
        '/tools/circuit-calc/rc-snubber',
        '/tools/circuit-calc/resistor-network',
        '/tools/circuit-calc/class-d-lc',
        '/tools/circuit-calc/lc-filter',
        '/tools/communication/serial-port',
        ...materialRoutes
      ]
      const previousTimeout = ACTION_TIMEOUT_MS
      page.setDefaultTimeout(60000)
      page.setDefaultNavigationTimeout(60000)
      const startedAt = Date.now()
      let prepErrors = []
      try {
        for (let round = 1; round <= 8; round += 1) {
          console.log('PREPARE workbench dependency round', round)
          const before = fullReloads.length
          const roundDiagStart = diagnostics.length
          const actionErrors = []
          try {
            for (const route of warmRoutes) {
              console.log('PREPARE route', route)
              await openWhilePreparing(route)
            }
            // 侧栏真实点击会加载与直接深链不同的入口 chunk；同样纳入预热。
            await openWhilePreparing('/tools/part-number/selector?view=smart')
          } catch (error) {
            // A failed first navigation during proven dev-server reload is preparation,
            // never a business pass. Retain the original error and retry a fresh document.
            const justReloaded = Date.now() - (fullReloads.at(-1) || 0) < 3000
            if (fullReloads.length === before && !(justReloaded && /net::ERR_ABORTED/.test(error.message))) throw error
            const failed = (receipt.preparationReloadFailures ??= [])
            failed.push({ round, fullReloads: fullReloads.length, message: error.message, diagnostics: diagnostics.slice(roundDiagStart) })
            console.log('PREPARE retry after observed reload:', error.message)
            // Vite dispatches the frame before browser location.reload commits. Do not let
            // that pending navigation abort the fresh preparation URL.
            await page.waitForTimeout(1200)
            continue
          }
          for (const label of filesOnly ? [] : [WS.comm, WS.part, WS.calc, WS.part]) {
            console.log('PREPARE sidebar', label)
            await page
              .getByRole('button', { name: label, exact: true })
              .click({ timeout: 60000 })
              .catch((error) => actionErrors.push(error.message))
            await page.waitForTimeout(1000)
          }
          // 设置页与返回工具台同样走懒加载；纳入预热。
          console.log('PREPARE settings and return')
          await page
            .locator('.ws-sidebar .ws-settings')
            .click({ timeout: 60000 })
            .catch((error) => actionErrors.push(error.message))
          await page
            .waitForSelector('[data-testid="desktop-settings"]', { timeout: 60000 })
            .catch((error) => actionErrors.push(error.message))
          await page
            .getByRole('button', { name: '物料选型', exact: true })
            .click({ timeout: 60000 })
            .catch((error) => actionErrors.push(error.message))
          await page.waitForTimeout(1000)
          // 迟依赖（导出 xlsx / 设置页 / 计算页 / 物料工具）在业务后段才被发现；
          // 预热阶段直接加载这些模块。冷缓存下 Vite 可能正重优化而返回 504，
          // 因此重试到「一次加载不再产生新的页面错误」为止。
          console.log('PREPARE real CSV and XLSX File Worker modules')
          let modulesWarm = false
          let importError = null
          for (let attempt = 1; attempt <= 5 && !modulesWarm; attempt += 1) {
            const beforeDiag = diagnostics.length
            importError = null
            await page
              .evaluate((filesOnly) =>
                Promise.all([
                  import('/src/features/materials/selection-output.ts'),
                  import('/src/features/materials/part-number/selection-columns.ts'),
                  import('/src/features/settings/DesktopSettings.vue'),
                  import('/src/views/tools/part-number/PartSelectionTool.vue'),
                  ...(filesOnly ? [] : [import('/src/features/calculator/BuckCalculator.vue')])
                ]).then(async () => {
                  // The File Worker loads its own module graph. Opening the file UI or
                  // importing the renderer module cannot warm that graph; the first
                  // export could otherwise trigger a full reload in the middle of a save.
                  const { FileService } = await import('/src/features/materials/files/client.ts')
                  let warmArtifact
                  const files = new FileService({
                    choose: async () => null,
                    consume: async token => {
                      if (token !== 'prepare-file' || !warmArtifact) throw new Error('unexpected warm-up grant')
                      return warmArtifact
                    }
                  })
                  for (const format of ['csv', 'xlsx']) {
                    const result = await files.export(['描述'], [['依赖预热']], format)
                    if (!result.bytes.length) throw new Error('File Worker warm-up returned no bytes')
                    // Import has additional lazy metadata dependencies. Warm the actual parse
                    // Worker with the export bytes, not a renderer-only module import.
                    warmArtifact = { name: 'prepare.' + format, format, sha256: '', bytes: result.bytes }
                    const parsed = await files.consume('prepare-file')
                    if (parsed.sheet.rows[0]?.cells[0]?.display !== '依赖预热')
                      throw new Error('File Worker warm-up import returned unexpected data')
                  }
                }),
                filesOnly
              )
              .catch((error) => {
                importError = error.message
              })
            await page.waitForTimeout(1000)
            modulesWarm = importError === null && diagnostics.length === beforeDiag
            if (importError !== null) console.log('PREPARE File Worker attempt', attempt, importError)
          }
          // full-reload 由依赖重优化异步触发；给一次有界静默观察，出现即再预热一轮。
          await page.waitForTimeout(5000)
          prepErrors = diagnostics.slice(prepDiagStart)
          receipt.preparation = {
            rounds: round,
            fullReloads: fullReloads.length,
            durationMs: Date.now() - startedAt,
            diagnostics: [...prepErrors],
            actionErrors,
            importError
          }
          if (
            fullReloads.length === before &&
            modulesWarm &&
            actionErrors.length === 0 &&
            diagnostics.length === roundDiagStart
          ) {
            // 准备阶段错误已保留在 receipt；只有完整一轮无重载、无操作/导入/页面错误才开始业务断言。
            diagnostics.length = prepDiagStart
            return
          }
        }
        receipt.preparationFailure = { fullReloads: fullReloads.length, prepErrors }
        throw new Error(
          'Vite dependency optimization did not settle before assertions (full-reloads=' +
            fullReloads.length +
            ', prepErrors=' +
            prepErrors.length +
            ')'
        )
      } finally {
        page.setDefaultTimeout(previousTimeout)
        page.setDefaultNavigationTimeout(previousTimeout)
      }
    }
    if (scope === 'matching-presentation') {
      await open('/tools/part-number/selector?view=smart')
      await test.step('matching presentation: responsive theme/language matrix', () => require('./matching-presentation.js')(page, receipt, RUN_DIR))
    } else if (scope === 'desktop-tools') {
      await prepareDependencies()
      await test.step('desktop calculators and synthetic serial', () => require('./desktop-tools.js')(page, receipt, open))
    } else if (scope === 'files') {
      await prepareDependencies({ filesOnly: true })
      await open('/tools/part-number/selector?view=bom')
      await test.step('file Worker and native grants', () => require('./workbench-files.js')(page, receipt, RUN_DIR))
    } else {
    await prepareDependencies()
    console.log('READY workbench dependencies and real application shell')

    for (const entry of ['/', '/tools']) {
      await open(entry)
      await page.waitForFunction(() => location.pathname === '/tools/part-number/selector')
      assert.equal(await isActive(WS.part), true)
      assert.equal(await page.getByRole('button', { name: '工具目录', exact: true }).count(), 0)
    }
    await open('/tools/dashboard')
    await page.getByRole('main').getByText('页面不存在', { exact: true }).waitFor()
    assert.equal(await isActive(WS.part), false)
    await page.getByRole('button', { name: '返回物料选型', exact: true }).click()
    await page.waitForFunction(() => location.pathname === '/tools/part-number/selector')
    receipt.cases.push({ entry: 'material-default-entry-and-retired-directory-feedback', ok: true })

    // Current application shell and in-memory session; no restart restoration.
    await open('/tools/part-number/selector?view=smart')
    await page.getByRole('heading', { name: '电子物料选型', exact: true }).waitFor()
    const mainTabLabels = await page.locator('.ps-workspace-nav [role="tab"]').allInnerTexts()
    assert.deepEqual(
      mainTabLabels.map((text) => text.trim()),
      ['智能选型', '规格匹配', 'BOM 批量匹配'],
      '物料选型顶层入口应收敛为单排 3 项'
    )
    // 旧路由兼容投影（无源品类 + fn=parse / fn=bom / 重复与 IC 非法参数）且不自动触发查询
    await open('/tools/part-number/selector?view=inductor&fn=parse')
    assert.equal(await page.getByTestId('material-tab-smart').getAttribute('aria-selected'), 'true')
    assert.equal(await page.getByTestId('smart-intent-parse').getAttribute('aria-checked'), 'true')
    assert.equal(await page.getByTestId('smart-parse-cat-inductor').getAttribute('aria-checked'), 'true')
    assert.equal(await page.evaluate(() => window.__wbSession.rows.length), 0)
    await open('/tools/part-number/selector?view=resistor&fn=bom')
    assert.equal(await page.getByTestId('material-tab-bom').getAttribute('aria-selected'), 'true')
    assert.equal(await page.evaluate(() => window.__wbSession.rows.length), 0)
    await open('/tools/part-number/selector?view=resistor&view=mlcc')
    assert.equal(await page.getByTestId('material-tab-smart').getAttribute('aria-selected'), 'true')
    assert.equal(await page.evaluate(() => window.__wbSession.rows.length), 0)
    // 亮/暗双主题检查智能选型意图胶囊与规格匹配统一品类条对比度
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark)
      const smartPillStyle = await page.getByTestId('smart-intent-auto').evaluate((el) => {
        const s = getComputedStyle(el)
        return { color: s.color, bg: s.backgroundColor }
      })
      assert.notEqual(smartPillStyle.color, smartPillStyle.bg)
    }
    await page.getByTestId('material-tab-spec').click()
    await page.getByTestId('material-view-spec').waitFor()
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark)
      const specCatStyle = await page.getByTestId('spec-category-resistor').evaluate((el) => {
        const s = getComputedStyle(el)
        return { color: s.color, bg: s.backgroundColor }
      })
      assert.notEqual(specCatStyle.color, specCatStyle.bg)
    }
    await page.evaluate(() => document.documentElement.classList.remove('dark'))
    await open('/tools/part-number/selector?view=smart')
    await page.getByRole('heading', { name: '电子物料选型', exact: true }).waitFor()
    assert.equal(await isActive(WS.part), true, '深链接 active 状态同步')
    await page.reload({ waitUntil: 'commit' })
    await page.waitForFunction(() => window.__wbReady === true)
    await page.getByRole('heading', { name: '电子物料选型', exact: true }).waitFor()
    assert.equal(await isActive(WS.part), true, '刷新后仍在同一深链接')
    assert.equal(await page.evaluate(() => window.__wbSession.rows.length), 0, '新页面会话为空')

    await page.getByRole('button', { name: WS.calc, exact: true }).click()
    await page.waitForFunction(() => location.pathname.includes('/tools/circuit-calc/buck'))
    assert.equal(await isActive(WS.calc), true)
    await page.goBack()
    await page.waitForFunction(() => location.pathname.includes('/tools/part-number/selector'))
    assert.equal(await isActive(WS.part), true)
    await page.goForward()
    await page.waitForFunction(() => location.pathname.includes('/tools/circuit-calc/buck'))
    assert.equal(await isActive(WS.calc), true)
    await page.keyboard.press('Control+k')
    const toolSearch = page.getByRole('dialog', { name: '工具搜索' })
    await toolSearch.waitFor()
    const searchRows = toolSearch.locator('.search-item')
    const scrollWrap = toolSearch.locator('.search-list .el-scrollbar__wrap')
    const selectedRowColors = await toolSearch.locator('.search-item.is-active').evaluate((row) => {
      const root = document.documentElement
      const initiallyDark = root.classList.contains('dark')
      const transition = row.style.transition
      row.style.transition = 'none'
      try {
        return [false, true].map((dark) => {
          root.classList.toggle('dark', dark)
          const sample = document.createElement('span')
          sample.style.color = 'var(--tool-wb-selected)'
          row.append(sample)
          const expected = getComputedStyle(sample).color
          sample.remove()
          return [getComputedStyle(row).backgroundColor, expected]
        })
      } finally {
        root.classList.toggle('dark', initiallyDark)
        row.style.transition = transition
      }
    })
    for (const [actual, expected] of selectedRowColors) assert.equal(actual, expected)
    receipt.cases.push({ entry: 'tool-search-selected-row-light-and-dark', ok: true })
    // Test the same list in a short viewport without depending on the current number of tools.
    await scrollWrap.evaluate((element) => { element.style.maxHeight = '160px' })
    await searchRows.nth(1).hover()
    await toolSearch.locator('.search-item.is-active').getByText('Buck 计算器', { exact: true }).waitFor()
    for (let index = 2; index < await searchRows.count(); index++)
      await page.keyboard.press('ArrowDown')
    await toolSearch.locator('.search-item.is-active').getByText('全局设置', { exact: true }).waitFor()
    assert.ok(await scrollWrap.evaluate((element) => {
      const active = element.querySelector('.search-item.is-active').getBoundingClientRect()
      const viewport = element.getBoundingClientRect()
      return element.scrollTop > 0 && active.top >= viewport.top - 1 && active.bottom <= viewport.bottom + 1
    }))
    const searchInput = page.getByPlaceholder('搜索工具名称 / 描述（Ctrl+K 唤起）')
    await searchInput.fill('串口')
    assert.equal(await searchRows.count(), 1)
    assert.match(await searchRows.first().innerText(), /串口调试/)
    assert.equal(await searchRows.first().locator('kbd').innerText(), 'Ctrl+9')
    await searchInput.fill('Buck')
    assert.equal(await searchRows.first().locator('kbd').innerText(), 'Ctrl+2')
    receipt.cases.push({ entry: 'tool-search-filtered-shortcuts-and-keyboard-scroll', ok: true })
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck')
    await page.keyboard.press('Control+1')
    await page.waitForFunction(() => location.pathname === '/tools/part-number/selector')
    assert.equal(await isActive(WS.part), true)
    receipt.cases.push({ entry: 'deep-link-empty-session-back-forward-keyboard', ok: true })
    console.log('PASS deep link, empty session, navigation history and keyboard')

    const returnPath = await page.evaluate(() => location.pathname + location.search)
    assert.equal(await page.locator('.ws-sidebar [aria-label="工具搜索"]').count(), 0)
    const searchButton = page.locator('.window-titlebar [data-testid="titlebar-search"]')
    assert.equal(await searchButton.getAttribute('aria-label'), '工具搜索')
    assert.equal(await searchButton.getAttribute('data-tauri-drag-region'), null)
    const dragSpacers = page.locator('.window-titlebar .titlebar-drag-spacer[data-tauri-drag-region]')
    assert.equal(await dragSpacers.count(), 2)
    for (const spacer of await dragSpacers.all()) {
      const box = await spacer.boundingBox()
      assert.ok(box && box.width >= 24, '顶栏搜索胶囊两侧应保留充足拖动空白')
    }
    await searchButton.press('Enter')
    await toolSearch.waitFor()
    await searchInput.fill('诊断')
    assert.equal(await searchRows.count(), 1)
    assert.match(await searchRows.first().innerText(), /诊断信息/)
    assert.equal(await searchRows.first().locator('kbd').count(), 0)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => location.pathname === '/tools/settings' && location.search === '?section=diagnostics')
    await page.getByTestId('desktop-settings').getByTestId('diagnostic-settings').waitFor()
    await page.getByRole('button', { name: '物料选型', exact: true }).click()
    await page.waitForFunction((path) => location.pathname + location.search === path, returnPath)

    await page.setViewportSize({ width: 1120, height: 900 })
    const sidebar = page.locator('.ws-sidebar--rail')
    await sidebar.waitFor()
    assert.equal(await sidebar.getByRole('button', { name: '工具搜索', exact: true }).count(), 0)
    for (const spacer of await dragSpacers.all()) {
      const box = await spacer.boundingBox()
      assert.ok(box && box.width >= 24, '窄窗下顶栏搜索胶囊两侧仍保留拖动空白')
    }
    await searchButton.click()
    await toolSearch.waitFor()
    await page.keyboard.press('Escape')
    await toolSearch.waitFor({ state: 'hidden' })
    const calculation = sidebar.getByRole('button', { name: '电路计算', exact: true })
    // 窄窗折叠按钮仍可正常展开完整覆盖侧栏，Escape 关闭
    await sidebar.locator('.ws-toggle').click()
    await page.locator('.ws-sidebar--overlay').waitFor()
    assert.equal(await page.locator('.ws-subnav').count(), 0)
    await page.keyboard.press('Escape')
    await page.locator('.ws-sidebar--overlay').waitFor({ state: 'hidden' })
    // 折叠态点击电路计算直接进入计算器画布（无二次弹出浮层）
    await calculation.press('Enter')
    await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck')
    assert.equal(await page.locator('.ws-rail-options, .ws-subnav').count(), 0)
    const canvasNav = page.getByTestId('calculator-canvas-nav')
    await canvasNav.waitFor()
    assert.equal(await canvasNav.getAttribute('data-nav-mode'), 'sidebar')
    assert.equal(await canvasNav.locator('.calc-nav-group').count(), 3)
    assert.equal(await canvasNav.locator('.calc-nav-btn').count(), 7)
    assert.equal(await canvasNav.getByTestId('calc-nav-class-d-lc-filter').innerText(), 'Class-D 音频 LC')
    await canvasNav.getByTestId('calc-nav-class-d-lc-filter').click()
    await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/class-d-lc')
    assert.equal(await page.locator('.ws-sidebar--overlay').count(), 0)
    // 会话内切去物料选型再回电路计算 -> 直接记忆回到 Class-D
    await sidebar.getByRole('button', { name: '物料选型', exact: true }).click()
    await page.waitForFunction(() => location.pathname === '/tools/part-number/selector')
    assert.equal(await page.getByTestId('calculator-canvas-nav').count(), 0)
    await calculation.click()
    await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/class-d-lc')
    // Ctrl+4 仍稳定进入 LC 滤波器，不受分组顺序或最近使用记忆影响
    await page.keyboard.press('Control+4')
    await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/lc-filter')
    // 设置往返优先恢复原路由，且设置页无左侧次级目录残留
    await sidebar.locator('.ws-settings').click()
    await page.getByTestId('desktop-settings').waitFor()
    assert.equal(await page.getByTestId('calculator-canvas-nav').count(), 0)
    await calculation.click()
    await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/lc-filter')
    // 通过画布导航切回 Buck（便于后续跨工具在途任务断言进入 Buck）
    await canvasNav.getByTestId('calc-nav-buck-calculator').click()
    await page.waitForFunction(() => location.pathname === '/tools/circuit-calc/buck')

    await sidebar.getByRole('button', { name: '物料选型', exact: true }).click()
    await page.waitForFunction(() => location.pathname === '/tools/part-number/selector')
    await page.setViewportSize({ width: 1440, height: 1000 })
    receipt.cases.push({ entry: 'sidebar-flat-canvas-nav-session-memory-and-ctrl4', ok: true })
    console.log('PASS flat sidebar, calculator canvas nav, session memory and settings return')
    await test.step('settings and shortcuts', () => require('./workbench-settings.js')(page, receipt, open))

    const smart = page.getByTestId('material-view-smart')
    const smartInput = smart.getByRole('textbox', { name: '智能选型输入' })
    await assertEmptySmartInput(smart)
    assert.equal(await page.locator('.tauri-status-bar, .status-catalog, .ps-selection-summary').count(), 0)
    assert.equal(await page.locator('.ws-footer button').count(), 1)
    assert.equal(await page.locator('.window-titlebar[data-tauri-drag-region]').count(), 1)
    for (const button of await page.locator('.window-titlebar .window-controls button').all()) await button.click()
    for (const edge of await page.locator('.window-edge').all()) await edge.dispatchEvent('mousedown', { button: 0 })
    const calls = await page.evaluate(() => window.__wbWindow)
    assert.deepEqual(calls.slice(0, 3).map(([cmd]) => cmd), ['plugin:window|minimize', 'plugin:window|toggle_maximize', 'plugin:window|close'])
    assert.equal(new Set(calls.slice(3).map(([, args]) => args.value)).size, 8)
    const card = await smart.locator('.smart-input').boundingBox()
    const canvas = await page.locator('.tool-content-scroll').boundingBox()
    assert.ok(Math.abs(card.x + card.width / 2 - canvas.x - canvas.width / 2) <= 1)
    assert.ok(card.y < canvas.y + 150, 'input stays at the top of the workbench')
    assert.equal(await page.getByText(/当前库暂无已核验记录/).count(), 0)
    await smartInput.fill('10k 0603 ±1%')
    await page.evaluate(() => {
      window.__wbBusinessProbe.holdNextRun = true
    })
    await smartInput.press('Control+Enter')
    await page.waitForFunction(() => window.__wbBusinessProbe.held !== null)
    assert.equal(await smartInput.inputValue(), '10k 0603 ±1%')
    assert.equal(await smart.getByTestId('smart-outcome').count(), 0, 'held run must not publish a premature result')
    assert.ok(Math.abs((await smart.locator('.smart-input').boundingBox()).y - card.y) <= 1, 'input top steady during held run')
    assert.equal(await page.evaluate(() => window.__wbSession.jobs[0].state), 'running')
    const sessionBefore = await page.evaluate(() => ({
      rows: window.__wbSession.rows.map((row) => row.id),
      jobs: window.__wbSession.jobs.map((job) => job.id)
    }))
    assert.equal(sessionBefore.rows.length, 1)
    assert.equal(sessionBefore.jobs.length, 1)
    await page.getByRole('button', { name: WS.calc, exact: true }).click()
    await page.waitForFunction(() => location.pathname.includes('/tools/circuit-calc/buck'))
    assert.equal(await page.evaluate(() => window.__wbSession.jobs[0].state), 'running')
    await page.evaluate(() => window.__wbBusinessProbe.release())
    await page.waitForFunction(() => window.__wbSession.jobs[0].state === 'completed')
    const afterRun = await page.evaluate(() => ({
      instances: window.__wbBusinessProbe.instances,
      terminated: window.__wbBusinessProbe.terminated,
      runs: window.__wbBusinessProbe.events.filter((e) => e.operation === 'run').length,
      cancellations: window.__wbBusinessProbe.events.filter((e) => e.operation === 'cancel').length,
      releases: window.__wbBusinessProbe.events.filter((e) => e.operation === 'release').length
    }))
    assert.deepEqual(afterRun, {
      instances: 1,
      terminated: 0,
      runs: 1,
      cancellations: 0,
      releases: 0
    })
    await page.getByRole('button', { name: WS.part, exact: true }).click()
    await page.waitForFunction(() => location.pathname.includes('/tools/part-number/selector'))
    await smart.getByTestId('smart-outcome').waitFor()
    const candidateTables = smart.getByTestId('candidate-results')
    await candidateTables.first().waitFor()
    const candidateRows = () => candidateTables.locator('.el-table__body-wrapper tbody tr').count()
    const rowsAfter = await candidateRows()
    assert.ok(rowsAfter > 0, '返回可继续查看同一在途任务的实际候选')
    assert.deepEqual(
      await page.evaluate(() => ({
        rows: window.__wbSession.rows.map((row) => row.id),
        jobs: window.__wbSession.jobs.map((job) => job.id)
      })),
      sessionBefore,
      '返回未丢来源行或任务身份'
    )
    await candidateTables.getByRole('button', { name: '详情/证据', exact: true }).first().click()
    await page.getByTestId('details-aside').waitFor()
    await page.getByText(/当前库暂无已核验记录/).waitFor({ timeout: 5000 })
    assert.equal(await candidateRows(), rowsAfter)
    const detailMessages = await page.evaluate(() => {
      const events = window.__wbBusinessProbe.events
      const runId = events.find((e) => e.operation === 'run').id
      return {
        runs: events.filter((e) => e.operation === 'run').length,
        samePool: events
          .filter((e) => e.operation === 'page' || e.operation === 'displayPage')
          .every((e) => e.id === runId),
        pages: events.filter((e) => e.operation === 'page' || e.operation === 'displayPage').length,
        terminated: window.__wbBusinessProbe.terminated
      }
    })
    assert.equal(detailMessages.runs, 1, '返回与详情不重新计算')
    assert.equal(detailMessages.samePool, true)
    assert.ok(detailMessages.pages > 0)
    assert.equal(detailMessages.terminated, 0)
    receipt.cases.push({
      entry: 'inflight-cross-tool-owner-details-same-pool',
      rows: rowsAfter,
      afterRun,
      detailMessages
    })
    console.log('PASS in-flight cross-tool navigation and same Worker pool')

    assert.equal(await smartInput.inputValue(), '10k 0603 ±1%', '自动识别提交后输入框必须保留已提交原文')
    const smartAddChecked = smart.locator('.smart-results-header').getByRole('button', { name: '加入选型结果', exact: true })
    assert.equal(await smartAddChecked.isDisabled(), true, '智能选型未勾选候选时加入按钮必须禁用')
    const disabledAddBg = await smartAddChecked.evaluate((button) => {
      const root = document.documentElement
      const initiallyDark = root.classList.contains('dark')
      try {
        return [false, true].map((dark) => {
          root.classList.toggle('dark', dark)
          const sample = document.createElement('span')
          sample.style.color = 'var(--tool-wb-accent)'
          button.append(sample)
          const expected = getComputedStyle(sample).color
          sample.remove()
          return [getComputedStyle(button).backgroundColor, expected]
        })
      } finally {
        root.classList.toggle('dark', initiallyDark)
      }
    })
    assert.notEqual(disabledAddBg[0][0], disabledAddBg[0][1], '亮色禁用态不得呈现可点击实心主按钮色')
    assert.notEqual(disabledAddBg[1][0], disabledAddBg[1][1], '暗色禁用态不得呈现可点击实心主按钮色')
    const firstCheckboxLabel = candidateTables.locator('label.el-checkbox').first()
    const firstCheckboxInput = candidateTables.locator('input[type="checkbox"]').first()
    assert.equal(await firstCheckboxInput.isChecked(), false, '初始候选复选框应为未勾选')
    assert.equal(
      await firstCheckboxLabel.evaluate((el) => el.classList.contains('is-checked')),
      false,
      '初始候选复选框不得带 is-checked 样式'
    )
    await firstCheckboxLabel.click()
    assert.equal(await firstCheckboxInput.isChecked(), true, '单击复选框后 input.checked 必须立刻变为 true')
    assert.equal(
      await firstCheckboxLabel.evaluate((el) => el.classList.contains('is-checked')),
      true,
      '单击复选框后视觉态必须立刻呈现 is-checked'
    )
    assert.equal(await smartAddChecked.isDisabled(), false, '勾选候选后加入按钮启用')
    await firstCheckboxLabel.click()
    assert.equal(await firstCheckboxInput.isChecked(), false, '再次单击复选框必须恢复未勾选')
    assert.equal(
      await firstCheckboxLabel.evaluate((el) => el.classList.contains('is-checked')),
      false,
      '取消勾选后视觉态必须移除 is-checked'
    )
    assert.equal(await smartAddChecked.isDisabled(), true, '取消勾选后加入按钮恢复禁用')

    await firstCheckboxLabel.click()
    assert.equal(await firstCheckboxInput.isChecked(), true, '重新勾选后复选框应选中')
    await smartAddChecked.click()
    await page.waitForFunction(
      () => window.__wbSession.rows.filter((row) => row.selection).length === 1
    )
    const selected = await page.evaluate(() => {
      const selection = window.__wbSession.rows.find((row) => row.selection).selection
      return {
        pn: selection.fact.entry.partNumber,
        source: selection.fact.source,
        trust: selection.trust,
        chosen: selection.userSelection
      }
    })
    assert.deepEqual(
      { source: selected.source, trust: selected.trust, chosen: selected.chosen },
      { source: 'rule-generated', trust: 'unverified', chosen: 'selected' }
    )
    assert.match(await smart.locator('.status-cell').first().innerText(), /未核验/)
    assert.equal(await page.locator('.ps-selection-summary').count(), 0)
    const drawerToggle = page.getByTestId('selection-drawer-toggle')
    assert.equal((await page.getByTestId('selection-drawer-count').innerText()).trim(), '1')
    await drawerToggle.click()
    const result = page.getByTestId('selection-result-panel')
    await result.getByTestId('selection-result-table').waitFor()
    assert.match(await result.getByTestId('selection-result-hint').innerText(), /保留各自的原始输入与来源.*移除结果不会删除原始 BOM 行或确认历史/)
    await result.getByTestId('column-config-button').click()
    const sourceColumn = page.getByTestId('column-toggle-source')
    await sourceColumn.click()
    assert.equal(await sourceColumn.getByRole('checkbox').isChecked(), true)
    await result.getByTestId('column-config-button').click()
    const table = result.getByTestId('selection-result-table')
    const headers = (await table.locator('.el-table__header-wrapper th').allTextContents())
      .map((value) => value.trim())
      .filter((value) => value !== '操作')
    const expectedHeaders = ['行号', '类别', '料号', '料号描述', '原始描述', '匹配度', '来源']
    assert.deepEqual(headers, expectedHeaders.map(label => label === '匹配度' ? '明确要求满足' : label),
      '显示列使用当前独立设置，条件满足数与旧导出评分分别展示')
    assert.equal((await table.locator('.score-text').first().innerText()).trim(),'3/3 项满足')
    const exportDocument = await page.evaluate(() => performance.timeOrigin)
    await result.getByTestId('export-button').click()
    await page.getByRole('menuitem', { name: 'CSV', exact: true }).click()
    await page.waitForFunction((timeOrigin) =>
      performance.timeOrigin !== timeOrigin ||
      window.__wbSaved.length >= 1 ||
      Boolean(document.querySelector('[data-testid="selection-output-error"]')),
    exportDocument)
    assert.equal(await page.evaluate(() => performance.timeOrigin), exportDocument,
      'document must not reload while CSV save is pending')
    assert.equal(await result.getByTestId('selection-output-error').count(), 0, 'CSV export must not display an error')
    assert.equal(await page.evaluate(() => window.__wbSaved.length), 1, 'one CSV save Frame')
    const exported = await page.evaluate(() => {
      const bytes = Uint8Array.from(window.__wbSaved[0].frame)
      if (bytes.length < 8 || [80, 66, 70, 49].some((byte, index) => bytes[index] !== byte))
        throw new Error('browser-bridge: invalid PBF1 export frame')
      const metadataLength = new DataView(bytes.buffer).getUint32(4, true)
      const metadata = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + metadataLength)))
      const body = bytes.subarray(8 + metadataLength)
      return {
        metadata,
        bom: body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf,
        text: new TextDecoder().decode(body)
      }
    })
    assert.deepEqual(exported.metadata, { name: '选型清单.csv' })
    assert.equal(exported.bom, true)
    assert.equal(
      exported.text.split(/\r?\n/)[0],
      expectedHeaders.map((value) => '"' + value + '"').join(',')
    )
    assert.ok(exported.text.includes(selected.pn), '导出包含实际选用料号')
    assert.match(exported.text, /,"0\.89",/, '导出保留同一快照真实评分而非条件满足数')
    assert.match(exported.text, /规则生成.*已选用.*未核验/, '导出明确规则来源与可信状态')
    await page.getByText('已导出 csv', { exact: true }).waitFor()
    assert.deepEqual(diagnostics, [], '工作台无未处理浏览器错误或 HTTP 错误')
    receipt.cases.push({
      entry: 'no-catalog-selection-visible-columns-file-worker-export',
      headers,
      selected,
      csvBytes: exported.text.length
    })
    console.log('PASS no-Catalog manual choice and real File Worker export')

    const selectionDrawer = page.getByRole('dialog', { name: '选型结果', exact: true })
    await selectionDrawer.locator('.el-drawer__close-btn').click()
    await selectionDrawer.waitFor({ state: 'hidden' })
    await page.getByTestId('details-aside').getByRole('button', { name: '关闭详情', exact: true }).click()
    await page.setViewportSize({ width: 1120, height: 800 })
    await page.getByRole('tab', { name: 'BOM 批量匹配', exact: true }).click()
    await page.evaluate(async () => {
      const { parseImport } = await import('/src/features/materials/files/parser.ts')
      const descriptions = Array.from({ length: 101 }, (_, i) => '电阻 ' + (i + 1) + 'kΩ 0603 ±1%')
      const bytes = new TextEncoder().encode(['描述', ...descriptions].join('\n'))
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
      return window.__wbGetService().application.importSheet(
        { id: crypto.randomUUID(), name: '长表.csv', sha256, format: 'csv', evidence: {} },
        await parseImport(bytes, 'csv')
      )
    })
    await page.waitForFunction(() =>
      document.querySelectorAll('.bom-table .el-table__body-wrapper tbody tr').length === 50
    )
    const longBom = page.getByTestId('material-view-bom')
    assert.equal(await longBom.getByTestId('bom-page-range').innerText(),'1–50 / 101')
    await longBom.locator('.bom-paging .el-pagination__sizes .el-select').click()
    await page.getByRole('option',{name:/100.*页/}).click()
    await page.waitForFunction(() =>
      document.querySelectorAll('.bom-table .el-table__body-wrapper tbody tr').length === 100
    )
    assert.equal(await longBom.getByTestId('bom-page-range').innerText(),'1–100 / 101')
    const workspaceScroll = page.locator('.tool-content-scroll > .el-scrollbar__wrap')
    assert.equal(await page.locator('.ps-selection-summary').count(), 0)
    assert.equal(await page.getByRole('button', { name: /^查看选型结果/, exact: false }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '打开选型结果', exact: true }).count(), 1)
    for (const width of [1120, 1024]) {
      await page.setViewportSize({ width, height: 800 })
      for (const ratio of [0, 0.5, 1]) {
        await workspaceScroll.evaluate((el, position) => {
          if (el.scrollHeight <= el.clientHeight) throw new Error('Expected a scrollable long BOM')
          el.scrollTop = (el.scrollHeight - el.clientHeight) * position
        }, ratio)
        const geometry = await drawerToggle.evaluate((button) => {
          const bounds = button.getBoundingClientRect()
          const viewport = button.closest('.tool-content-scroll > .el-scrollbar__wrap').getBoundingClientRect()
          const icon = button.querySelector('svg').getBoundingClientRect()
          const hit = document.elementFromPoint(icon.left + icon.width / 2, icon.top + icon.height / 2)
          return {
            top: bounds.top - viewport.top,
            right: viewport.right - icon.right,
            width: bounds.width,
            visible: bounds.top >= viewport.top && bounds.bottom <= viewport.bottom && bounds.right <= viewport.right,
            clickable: button.contains(hit)
          }
        })
        const context = JSON.stringify({ width, ratio, ...geometry })
        assert.ok(geometry.visible && geometry.clickable, context)
        assert.ok(geometry.top <= 48 && geometry.right <= 96 && geometry.width <= 96, context)
        await drawerToggle.click()
        await selectionDrawer.waitFor()
        await selectionDrawer.getByTestId('selection-result-table').waitFor()
        await selectionDrawer.locator('.el-drawer__close-btn').click()
        await selectionDrawer.waitFor({ state: 'hidden' })
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('tab', { name: '智能选型', exact: true }).click()
    receipt.cases.push({ entry: 'selection-drawer-single-entry-in-narrow-long-bom', ok: true })
    console.log('PASS selection drawer remains single entry in a narrow long BOM')

    // catalog 范围保留公共烟测与 Catalog 场景；默认还运行完整会话/Worker 场景。
    await test.step('real Worker lifecycle and 125s timeout', () => require('./workbench-runtime.js')(page, receipt))
    await test.step('Catalog exact evidence', () => require('./workbench-catalog.js')(page, receipt))
    await test.step('local feedback and diagnostics', () => require('./workbench-feedback.js')(page, receipt))

    // Feedback intentionally ends on the Settings diagnostics route. Restore the
    // real material workspace before exercising its keyboard shortcut and reload.
    await page.getByRole('button', { name: '物料选型', exact: true }).click()
    await page.getByRole('heading', { name: '电子物料选型', exact: true }).waitFor()
    await page.getByRole('tab', { name: 'BOM 批量匹配', exact: true }).click()
    const bomInput = page.getByTestId('material-view-bom').getByRole('textbox', { name: 'BOM 文本输入' })
    if (!(await bomInput.isVisible())) await page.getByRole('button', { name: '展开输入区', exact: true }).click()
    const beforeKeyboardBom = await page.evaluate(() => window.__wbSession.rows.length)
    await bomInput.fill('电阻 1kΩ 0603 ±1% 0.1W')
    await bomInput.press('Control+Enter')
    await page.waitForFunction(
      (before) => window.__wbSession.rows.length === before + 1 &&
        window.__wbSession.rows.at(-1).lastRun?.state === 'completed',
      beforeKeyboardBom
    )
    const checkBomActions = async (themeName) => {
      const expectedColor = await page.evaluate(() => {
        const sample = document.createElement('span')
        sample.style.color = 'var(--tool-wb-accent)'
        document.body.append(sample)
        const value = getComputedStyle(sample).color
        sample.remove()
        return value
      })
      const read = () => page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('.bom-table .el-table__body-wrapper tbody tr'))
        const row = rows.at(-1)
        const labels = ['查看候选', '自动选型']
        return labels.map((label) => {
          const btn = Array.from(row?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === label)
          if (!btn) return null
          const rect = btn.getBoundingClientRect()
          return { label, color: getComputedStyle(btn).color, disabled: btn.disabled, w: rect.width, h: rect.height }
        })
      })
      await page.waitForFunction((expected) => {
        const rows = Array.from(document.querySelectorAll('.bom-table .el-table__body-wrapper tbody tr'))
        const row = rows.at(-1)
        return ['查看候选', '自动选型'].every((label) => {
          const btn = Array.from(row?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === label)
          return btn && getComputedStyle(btn).color === expected
        })
      }, expectedColor, { timeout: 2000 }).catch(() => {})
      const buttons = await read()
      for (const item of buttons) {
        assert.ok(item && !item.disabled && item.w > 0 && item.h > 0, `BOM action button visible in ${themeName}`)
        assert.equal(item.color, expectedColor, `BOM action button ${item.label} readable in ${themeName}`)
      }
      const lastRow = page.locator('.bom-table .el-table__body-wrapper tbody tr').last()
      await lastRow.getByRole('button', { name: '更多操作', exact: true }).click()
      const rerun = page.getByRole('menuitem', { name: '重新判定', exact: true })
      await rerun.waitFor()
      assert.equal(await rerun.isVisible(), true)
      assert.equal(await rerun.getAttribute('aria-disabled'), 'false')
      const menuColor = await rerun.evaluate(el => getComputedStyle(el).color)
      const expectedMenuColors = await page.evaluate(() => {
        const sample = document.createElement('span')
        document.body.append(sample)
        const colors = ['--el-text-color-regular', '--el-color-primary'].map(token => {
          sample.style.color = 'var(' + token + ')'
          return getComputedStyle(sample).color
        })
        sample.remove()
        return colors
      })
      assert.ok(expectedMenuColors.includes(menuColor), 'rerun menu item uses readable normal or focused theme color')
      await page.keyboard.press('Escape')
    }
    await checkBomActions('light')
    await switchTheme(page, '深色')
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'))
    await checkBomActions('dark')
    await switchTheme(page, '浅色')
    await page.waitForFunction(() => !document.documentElement.classList.contains('dark'))
    receipt.cases.push({ entry: 'material-keyboard-submit-real-smart-and-bom-worker', ok: true })

    await page.reload({ waitUntil: 'commit' })
    await page.waitForFunction(() => window.__wbReady === true)
    await page.getByRole('heading', { name: '电子物料选型', exact: true }).waitFor()
    assert.equal(
      await page.evaluate(() => window.__wbSession.rows.length),
      0,
      '新文档不恢复工作内容'
    )
    assert.ok(
      await page.evaluate(() => window.__wbSession.settings.columns.includes('source')),
      '独立显示设置保留'
    )
    receipt.cases.push({ entry: 'new-session-empty-independent-settings-retained', ok: true })
    const historyKey = 'derate-recent-inputs:v1'
    await page.evaluate(key => localStorage.removeItem(key), historyKey)
    await page.reload({ waitUntil: 'commit' })
    await page.waitForFunction(() => window.__wbReady === true)
    await page.getByTestId('material-tab-smart').click()
    const recentSearch = '10kΩ 0603 ±1%'
    const historySmart = page.getByTestId('material-view-smart')
    await historySmart.getByTestId('smart-intent-auto').click()
    const historyInput = historySmart.getByRole('textbox').first()
    await historyInput.fill(recentSearch)
    await historyInput.press('Control+Enter')
    await page.waitForFunction(() => window.__wbSession.rows.length === 1)
    const recent = historySmart.getByTestId('smart-recent-queries').getByRole('button', { name: recentSearch, exact: true })
    await recent.waitFor()
    await page.reload({ waitUntil: 'commit' })
    await page.waitForFunction(() => window.__wbReady === true)
    await page.getByTestId('material-tab-smart').click()
    assert.equal(await page.evaluate(() => window.__wbSession.rows.length), 0)
    await recent.click()
    await page.waitForFunction(() => window.__wbSession.rows.length === 1)
    await historySmart.getByTestId('smart-clear-recent').click()
    await page.reload({ waitUntil: 'commit' })
    await page.waitForFunction(() => window.__wbReady === true)
    assert.equal(await page.evaluate(key => localStorage.getItem(key), historyKey), null)
    assert.equal(await recent.count(), 0)
    receipt.cases.push({ entry: 'recent-input-survives-reload-reruns-and-clears-without-session', ok: true })
    await open('/tools/circuit-calc/buck')
    const dutyResult = page.locator('[data-testid="converter-results"] [data-result="duty"]')
    await dutyResult.getByText('占空比', { exact: true }).waitFor()
    const dutyZh = await dutyResult.locator('dd').first().innerText()
    assert.match(dutyZh, /%/)
    await open('/tools/settings')
    await page.locator('#desktop-locale').selectOption('en-US')
    assert.equal(await page.locator('html').getAttribute('lang'), 'en-US')
    await open('/tools/circuit-calc/buck')
    await dutyResult.getByText('Duty cycle', { exact: true }).waitFor()
    assert.equal(await dutyResult.locator('dd').first().innerText(), dutyZh)
    await page.getByTestId('converter-open-ripple').click()
    await page.getByText('Buck ripple check', { exact: true }).first().waitFor()
    await open('/tools/settings')
    await page.locator('#desktop-locale').selectOption('zh-CN')
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN')
    receipt.cases.push({ entry: 'switch-language-via-settings-and-compare-buck-numeric-result', ok: true })


    }
    receipt.retiredEgressAttempts = retiredEgress
    assert.deepEqual(retiredEgress, [], '启动、导航和本地反馈不得使用已废弃端点')
    receipt.verdict = 'PASS'
    receipt.nativeBoundary ||=
      'Real App/router, business and file Workers; one run send delayed, never fabricated. Only native file/event/window/Catalog boundaries use isolated IPC mocks. No native file authorization, Catalog signature or installation claim.'
    receipt.diagnostics = diagnostics
    fs.writeFileSync(
      path.join(RUN_DIR, receiptName),
      JSON.stringify(receipt, null, 2)
    )
    console.log('PASS workbench session, navigation and export;', receipt.executor, receipt.browser)
  } catch (error) {
    receipt.verdict = 'FAIL'
    receipt.error = error.message
    receipt.diagnostics = diagnostics
    receipt.fullReloads = fullReloads.length
    receipt.navigationTail = navigationTrace.slice(-40)
    receipt.pendingRequests = [...pendingRequests]
    try {
      receipt.pageState = await page.evaluate(() => ({
        url: location.href,
        ready: window.__wbReady === true,
        documentState: document.readyState,
        title: document.title,
        body: document.body?.innerText.slice(0, 3000),
        scripts: [...document.scripts].map((script) => script.src)
      }))
    } catch (stateError) {
      receipt.pageStateError = stateError.message
    }
    try {
      receipt.overlay = await page
        .locator('vite-error-overlay')
        .evaluateAll((elements) =>
          elements.map((el) => el.shadowRoot?.textContent || el.textContent)
        )
    } catch (overlayError) {
      // Preserve the original harness failure if navigation already destroyed this page context.
      receipt.overlay = []
      receipt.overlayReadError = overlayError.message
    }
    fs.writeFileSync(
      path.join(RUN_DIR, receiptName),
      JSON.stringify(receipt, null, 2)
    )
    throw error
  }
})
}

const LONG_RECENT_QUERIES = [
  '10kΩ 0603 ±1% 1/10W thick film chip resistor',
  '100nF 0603 X7R 50V ±10% multilayer ceramic capacitor with long engineering description and tolerance detail',
  '10uH 3225 ±20% 1A 240mΩ shielded power inductor long history entry',
  'GR0603F10KT5G00 0603 10kΩ ±1% 1/10W long part number parse history entry',
  'RC0603FR-0710KL 0603 10kΩ ±1% 1/10W long part number parse history entry five'
]

test('workbench: smart recent queries align with the hero card across geometry, history and appearance', async ({ page, baseURL, tauriMock }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  page.setDefaultTimeout(120000)
  page.setDefaultNavigationTimeout(120000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await tauriMock(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    return {
      transformCallback: () => 1,
      unregisterCallback() {},
      invoke: async (cmd) => {
        if (cmd === 'plugin:app|version') return 'browser-bridge'
        if (cmd === 'diagnostics_status') return true
        if (cmd === 'catalog_local_hold') return 'fixture-empty-lease'
        if (cmd === 'catalog_local_release') return null
        if (cmd === 'catalog_local_summary') {
          return {
            protocolVersion: 'derate.catalog/1.0',
            generation: 0,
            snapshotKey: 'fixture-empty', projectionBytes: 0,
            mounts: [],
            history: [],
            counts: { draft: 0, verified: 0, tombstone: 0 }
          }
        }
        if (cmd === 'plugin:event|listen') return 1
        if (cmd === 'plugin:event|unlisten') return null
        if (cmd === 'plugin:window|is_maximized') return false
        return null
      }
    }
  })
  const SMART_URL =
    baseURL +
    '/tools/part-number-routing/workbench.html?route=' +
    encodeURIComponent('/tools/part-number/selector?view=smart')
  const smart = page.getByTestId('material-view-smart')
  const settleFrames = async () => {
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    )
  }
  const settle = async () => {
    await settleFrames()
    await page.waitForTimeout(300)
  }
  const setAppearance = async (language, mode) => {
    await page.evaluate(async ({ language, mode }) => {
      const { setLocale } = await import('/src/composables/useLocale.ts')
      const { setTheme } = await import('/src/composables/useDesktopTheme.ts')
      setLocale(language)
      setTheme(mode)
    }, { language, mode })
    await page.waitForFunction(
      ({ language, mode }) =>
        document.documentElement.lang === language &&
        document.documentElement.classList.contains('dark') === (mode === 'dark'),
      { language, mode }
    )
    await settleFrames()
  }
  const seedHistory = async (items) => {
    await page.evaluate((items) => {
      const key = 'derate-recent-inputs:v1'
      if (!items.length) {
        localStorage.removeItem(key)
        return
      }
      localStorage.setItem(
        key,
        JSON.stringify({ auto: items, 'parse/auto': items, 'fuzzy/resistor': items })
      )
    }, items)
    await page.goto(SMART_URL, { waitUntil: 'commit' })
    await page.waitForFunction(() => window.__wbReady === true)
    await assertEmptySmartInput(smart)
    await settleFrames()
  }
  const collect = () =>
    page.evaluate(() => {
      const rect = (element) => {
        const bounds = element.getBoundingClientRect()
        return {
          left: bounds.left,
          right: bounds.right,
          top: bounds.top,
          bottom: bounds.bottom,
          width: bounds.width,
          height: bounds.height
        }
      }
      const host = document.querySelector('.tool-content-scroll')
      const documentMetrics = {
        document: {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth
        },
        canvas: null,
        host: host ? { scrollWidth: host.scrollWidth, clientWidth: host.clientWidth } : null
      }
      const canvas = document.querySelector('.part-selection')
      if (canvas) {
        documentMetrics.canvas = {
          scrollWidth: canvas.scrollWidth,
          clientWidth: canvas.clientWidth
        }
      }
      const view = document.querySelector('[data-testid="material-view-smart"]')
      const card = view?.querySelector('.smart-input')
      if (!card) return { card: null, recent: null, overflow: documentMetrics }
      const cardRect = rect(card)
      const recent = view.querySelector('[data-testid="smart-recent-queries"]')
      if (!recent) {
        return {
          card: { ...cardRect, scrollWidth: card.scrollWidth, clientWidth: card.clientWidth },
          recent: null,
          overflow: documentMetrics
        }
      }
      const main = recent.querySelector('.recent-queries-main')
      const label = recent.querySelector('.recent-label')
      const list = recent.querySelector('.recent-query-list')
      const clear = recent.querySelector('[data-testid="smart-clear-recent"]')
      const chips = [...recent.querySelectorAll('.recent-query-chip')]
      const style = (element) => getComputedStyle(element)
      return {
        card: { ...cardRect, scrollWidth: card.scrollWidth, clientWidth: card.clientWidth },
        recent: { ...rect(recent), scrollWidth: recent.scrollWidth, clientWidth: recent.clientWidth },
        main: rect(main),
        label: { ...rect(label), scrollWidth: label.scrollWidth, clientWidth: label.clientWidth },
        list: rect(list),
        clear: {
          ...rect(clear),
          scrollWidth: clear.scrollWidth,
          clientWidth: clear.clientWidth,
          text: clear.textContent.trim()
        },
        chips: chips.map((chip) => ({
          ...rect(chip),
          top: chip.getBoundingClientRect().top,
          scrollWidth: chip.scrollWidth,
          clientWidth: chip.clientWidth,
          text: chip.textContent.trim()
        })),
        childClasses: [...recent.children].map((child) => child.className),
        chipInsideMain: chips.every((chip) => main.contains(chip)),
        colors: {
          label: style(label).color,
          canvas: style(canvas).backgroundColor,
          chipFg: style(chips[0]).color,
          chipBg: style(chips[0]).backgroundColor,
          clearFg: style(clear).color,
          clearBg: style(clear).backgroundColor
        },
        overflow: documentMetrics
      }
    })
  const parseRgb = (value) => {
    const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number)
    if (!channels || channels.length !== 3) throw new Error('Unable to parse color: ' + value)
    return channels
  }
  const luminance = (color) => {
    const channels = parseRgb(color).map((value) => {
      const channel = value / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  }
  const contrastRatio = (foreground, background) => {
    const foregroundLuminance = luminance(foreground)
    const backgroundLuminance = luminance(background)
    return (
      (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
      (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
    )
  }
  const assertNoHorizontalOverflow = (geometry, context) => {
    for (const [name, metrics] of Object.entries(geometry.overflow)) {
      if (!metrics) continue
      assert.ok(
        metrics.scrollWidth <= metrics.clientWidth + 1,
        `${context}: ${name} horizontal overflow ${metrics.scrollWidth} > ${metrics.clientWidth}`
      )
    }
  }
  const assertRecentGeometry = (geometry, context) => {
    assert.ok(geometry.card, context + ': smart input card visible')
    assert.ok(geometry.recent, context + ': recent queries visible')
    assert.ok(geometry.main && geometry.label && geometry.list && geometry.clear, context + ': recent structure')
    assert.ok(
      Math.abs(geometry.recent.left - geometry.card.left) <= 1,
      `${context}: recent left ${geometry.recent.left} vs card ${geometry.card.left}`
    )
    assert.ok(
      Math.abs(geometry.recent.width - geometry.card.width) <= 1,
      `${context}: recent width ${geometry.recent.width} vs card ${geometry.card.width}`
    )
    assert.ok(
      Math.abs(geometry.clear.right - geometry.card.right) <= 1,
      `${context}: clear right ${geometry.clear.right} vs card right ${geometry.card.right}`
    )
    assert.ok(
      Math.abs(geometry.clear.right - geometry.recent.right) <= 1,
      `${context}: clear right ${geometry.clear.right} vs recent right ${geometry.recent.right}`
    )
    assert.ok(geometry.main.right <= geometry.clear.left + 1, context + ': main and clear separated')
    assert.ok(
      geometry.childClasses.length === 2 &&
        geometry.childClasses[0].includes('recent-queries-main') &&
        geometry.childClasses[1].includes('recent-clear') &&
        geometry.chipInsideMain,
      context + ': clear button follows label and history chips'
    )
    assert.ok(
      geometry.label.left >= geometry.recent.left - 1 &&
        geometry.label.right <= geometry.main.right + 1,
      context + ': recent label inside left group'
    )
    for (const chip of geometry.chips) {
      assert.ok(
        chip.left >= geometry.recent.left - 1 && chip.right <= geometry.clear.left + 1,
        `${context}: chip outside left group: ${chip.text}`
      )
      assert.ok(
        chip.scrollWidth <= chip.clientWidth + 1,
        `${context}: chip text clipped (${chip.scrollWidth} > ${chip.clientWidth}): ${chip.text}`
      )
    }
    assert.ok(
      geometry.clear.scrollWidth <= geometry.clear.clientWidth + 1,
      context + ': clear button text clipped'
    )
    assert.ok(
      geometry.label.scrollWidth <= geometry.label.clientWidth + 1,
      context + ': recent label text clipped'
    )
    assert.ok(
      geometry.recent.scrollWidth <= geometry.recent.clientWidth + 1,
      context + ': recent container horizontal overflow'
    )
    assertNoHorizontalOverflow(geometry, context)
    const ratios = {}
    for (const [name, foreground, background] of [
      ['label', geometry.colors.label, geometry.colors.canvas],
      ['chip', geometry.colors.chipFg, geometry.colors.chipBg],
      ['clear', geometry.colors.clearFg, geometry.colors.clearBg]
    ]) {
      const ratio = contrastRatio(foreground, background)
      assert.ok(ratio >= 4.5, `${context}: ${name} contrast ${ratio.toFixed(2)} < 4.5`)
      ratios[name] = Number(ratio.toFixed(2))
    }
    return ratios
  }
  const round = (value) => Number(value.toFixed(2))
  const summarize = (geometry) => ({
    card: {
      left: round(geometry.card.left),
      width: round(geometry.card.width),
      right: round(geometry.card.right),
      top: round(geometry.card.top)
    },
    recent: {
      left: round(geometry.recent.left),
      width: round(geometry.recent.width),
      right: round(geometry.recent.right),
      height: round(geometry.recent.height)
    },
    clear: {
      left: round(geometry.clear.left),
      right: round(geometry.clear.right),
      width: round(geometry.clear.width)
    },
    leftDelta: round(Math.abs(geometry.recent.left - geometry.card.left)),
    widthDelta: round(Math.abs(geometry.recent.width - geometry.card.width)),
    clearRightDelta: round(Math.abs(geometry.clear.right - geometry.card.right)),
    chipCount: geometry.chips.length,
    chipRows: new Set(geometry.chips.map((chip) => Math.round(chip.top))).size,
    maxChipHeight: round(Math.max(...geometry.chips.map((chip) => chip.height))),
    maxChipScrollDelta: round(
      Math.max(...geometry.chips.map((chip) => chip.scrollWidth - chip.clientWidth))
    ),
    maxHorizontalOverflow: round(
      Math.max(
        ...Object.values(geometry.overflow)
          .filter(Boolean)
          .map((metrics) => metrics.scrollWidth - metrics.clientWidth)
      )
    )
  })
  const receipt = {
    verdict: 'PASS',
    target: 'Workbench smart recent query geometry',
    viewportCases: [],
    resultStateCases: [],
    pageErrors: errors
  }
  try {
    await page.goto(SMART_URL, { waitUntil: 'commit' })
    await page.waitForFunction(() => window.__wbReady === true)
    await assertEmptySmartInput(smart)
    await settleFrames()
    const intentGroup = smart.getByTestId('smart-intent-group')
    const tabs = group => group.getByRole('radio').evaluateAll(buttons=>buttons.map(button=>button.tabIndex))
    assert.deepEqual(await tabs(intentGroup), [0,-1,-1])
    await smart.getByTestId('smart-intent-auto').focus()
    await page.keyboard.press('ArrowRight')
    assert.equal(await smart.getByTestId('smart-intent-fuzzy').getAttribute('aria-checked'),'true')
    const fuzzyGroup=smart.getByTestId('smart-fuzzy-category-group')
    assert.equal((await tabs(fuzzyGroup)).filter(i=>i===0).length,1)
    await fuzzyGroup.locator('[tabindex="0"]').focus()
    await page.keyboard.press('End')
    assert.equal(await smart.getByTestId('smart-fuzzy-cat-inductor').getAttribute('aria-checked'),'true')
    await smart.getByTestId('smart-intent-fuzzy').focus()
    await page.keyboard.press('ArrowRight')
    const parseGroup=smart.getByTestId('smart-parse-category-group')
    assert.equal((await tabs(parseGroup)).filter(i=>i===0).length,1)
    await page.keyboard.press('Home')
    assert.equal(await smart.getByTestId('smart-intent-auto').getAttribute('aria-checked'),'true')

    const viewports = [
      { width: 1440, height: 900 },
      { width: 1080, height: 720 }
    ]
    const appearances = [
      ['zh-CN', 'light'],
      ['zh-CN', 'dark'],
      ['en-US', 'light'],
      ['en-US', 'dark']
    ]
    const historyScenarios = [
      { name: 'zero', items: [] },
      { name: 'one', items: ['10kΩ 0603 ±1% 1/10W'] },
      { name: 'many-long', items: LONG_RECENT_QUERIES }
    ]
    for (const scenario of historyScenarios) {
      await seedHistory(scenario.items)
      for (const viewport of viewports) {
        await page.setViewportSize(viewport)
        for (const [language, theme] of appearances) {
          await setAppearance(language, theme)
          const context = `${scenario.name}/${viewport.width}x${viewport.height}/${language}/${theme}`
          const geometry = await collect()
          const layout = await smart.locator('.smart-input').evaluate((card) => {
            const bounds = (selector) => card.querySelector(selector).getBoundingClientRect()
            const modes = bounds('[data-testid="smart-intent-group"]')
            const submit = bounds('.smart-submit')
            return {
              radius: parseFloat(getComputedStyle(card).borderTopLeftRadius),
              inset: bounds('textarea').left - card.getBoundingClientRect().left,
              offset: Math.abs(modes.top + modes.height / 2 - submit.top - submit.height / 2),
              bottomGap: card.getBoundingClientRect().bottom - submit.bottom
            }
          })
          assert.ok(layout.radius <= layout.inset, context + ': input inside rounded corners')
          assert.ok(layout.offset <= 1, context + ': modes and submit aligned')
          assert.ok(layout.bottomGap <= 20, context + ': no unused row below submit')
          if (scenario.items.length === 0) {
            assert.ok(geometry.card, context + ': smart input card visible')
            assert.equal(geometry.recent, null, context + ': no recent queries block')
            assert.equal(await smart.getByTestId('smart-recent-queries').count(), 0, context)
            assertNoHorizontalOverflow(geometry, context)
            receipt.viewportCases.push({ context, history: scenario.name, viewport, language, theme, recentVisible: false })
            continue
          }
          const ratios = assertRecentGeometry(geometry, context)
          const summary = summarize(geometry)
          if (scenario.name === 'many-long') {
            assert.ok(summary.chipRows >= 2, context + ': long history chips must wrap onto multiple rows')
            assert.ok(summary.maxChipHeight > 34, context + ': long history chip text must wrap naturally')
          }
          receipt.viewportCases.push({ context, history: scenario.name, viewport, language, theme, ...summary, contrast: ratios })
        }
      }
    }

    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      await seedHistory(LONG_RECENT_QUERIES)
      await setAppearance('zh-CN', 'light')
      const modeGeometry = {}
      for (const intent of ['auto', 'fuzzy', 'parse']) {
        await smart.getByTestId('smart-intent-' + intent).click()
        await settle()
        const geometry = await collect()
        const ratios = assertRecentGeometry(geometry, `${viewport.width} mode=${intent}`)
        modeGeometry[intent] = { ...summarize(geometry), contrast: ratios }
      }
      await smart.getByTestId('smart-intent-auto').click()
      await settle()
      const input = smart.getByRole('textbox').first()
      await input.fill('10kΩ 0603 ±1%')
      await input.press('Shift+Enter')
      assert.equal(await input.inputValue(), '10kΩ 0603 ±1%\n')
      await input.press('Backspace')
      await input.press('Enter')
      await smart.getByTestId('smart-outcome').waitFor()
      await smart.getByTestId('candidate-results').locator('tbody tr').first().waitFor()
      await settle()
      assert.equal(await input.inputValue(), '10kΩ 0603 ±1%', 'result preserves the submitted draft')
      assert.equal(await smart.getByTestId('smart-outcome').count(), 1)
      const resultGeometry = await collect()
      assert.ok(Math.abs(resultGeometry.card.top - modeGeometry.auto.card.top) <= 1, 'input top steady from empty to result')
      const resultRatios = assertRecentGeometry(resultGeometry, `${viewport.width} auto results`)
      for (const intent of ['fuzzy', 'parse', 'auto']) {
        await smart.getByTestId('smart-intent-' + intent).click()
        await settle()
        if (intent === 'auto') await smart.getByTestId('smart-outcome').waitFor()
        assertRecentGeometry(await collect(), `${viewport.width} result switch=${intent}`)
      }
      receipt.resultStateCases.push({
        viewport,
        modes: modeGeometry,
        autoResult: { ...summarize(resultGeometry), contrast: resultRatios }
      })
    }
    assert.deepEqual(errors, [], 'No page errors during smart recent geometry test')
    fs.writeFileSync(
      path.join(receiptDirectory(testInfo), 'browser-workbench-recent-queries-receipt.json'),
      JSON.stringify(receipt, null, 2)
    )
    console.log('PASS smart recent query geometry, wrapping, modes, locale and theme matrix')
  } catch (error) {
    receipt.verdict = 'FAIL'
    receipt.error = error.message
    receipt.pageErrors = errors
    fs.writeFileSync(
      path.join(receiptDirectory(testInfo), 'browser-workbench-recent-queries-receipt.json'),
      JSON.stringify(receipt, null, 2)
    )
    throw error
  }
})


test('workbench: BOM paste replacement protects adopted drafts without appending old rows', async ({ page, baseURL }) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(40_000)
  await page.goto(baseURL + '/tools/part-number-routing/workbench.html', { waitUntil: 'commit' })
  await page.waitForFunction(() => window.__wbReady === true)
  await page.getByTestId('material-tab-bom').click()
  const bom = page.getByTestId('material-view-bom')
  const input = bom.getByRole('textbox', { name: 'BOM 文本输入' })
  const original = '电阻 0402 10k 1%\n电阻 0402 4.7k 1%'
  const edited = original + '\n电阻 0402 1k 1%'
  await input.fill(original)
  await input.press('Control+Enter')
  const drafts = bom.locator('[data-testid^="bom-adopt-draft-"]')
  await drafts.nth(1).waitFor()
  await drafts.first().click()
  await drafts.nth(1).waitFor({ state: 'detached' })
  if (!await input.isVisible()) await bom.getByRole('button', { name: '展开输入区' }).click()
  await input.fill(edited)
  await input.press('Control+Enter')
  const dialog = page.locator('.el-message-box')
  await dialog.getByText(/上次粘贴的 2 行.*其中 1 行/).waitFor()
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), edited)
  assert.equal(await drafts.count(), 1)
  await input.press('Control+Enter')
  await dialog.getByRole('button', { name: '替换并匹配' }).click()
  await drafts.nth(2).waitFor()
  assert.equal(await bom.locator('.el-table__body tr.el-table__row').count(), 3)
  assert.deepEqual(errors, [])
})

test('workbench: BOM row page and filter selection scope, target clear and late run fencing', async ({ page, browser, baseURL, tauriMock }, testInfo) => {
  const cases = []
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 1000 })
  page.setDefaultTimeout(40_000)
  test.setTimeout(180_000)
  await tauriMock(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    return { invoke: async cmd => {
      if (cmd === 'plugin:app|version') return 'browser-bridge'
      if (cmd === 'plugin:event|listen') return 1
      if (cmd === 'catalog_local_hold') return 'fixture-empty'
      if (cmd === 'catalog_local_release') return null
      if (cmd === 'catalog_local_summary') return {
        protocolVersion: 'derate.catalog/1.0', generation: 0, snapshotKey: 'fixture-empty', projectionBytes: 0,
        mounts: [], history: [], counts: { draft: 0, verified: 0, tombstone: 0 }
      }
      return null
    } }
  })
  await page.goto(baseURL + '/tools/part-number-routing/workbench.html?route=' +
    encodeURIComponent('/tools/part-number/selector?view=bom'), { waitUntil: 'commit' })
  const bom = page.getByTestId('material-view-bom')
  await bom.waitFor()
  await page.waitForFunction(() => window.__wbReady === true)
  const ids = await page.evaluate(async () => {
    const { getMaterialService } = await import('/src/features/materials/application-service.ts')
    const { getCatalogApplication } = await import('/src/features/catalog/index.ts')
    window.__wbGetService = getMaterialService
    window.__wbGetCatalog = getCatalogApplication
    const { catalogPairFixture } = await import('/tests/features/catalog/record-fixture.ts')
    const { syntheticCatalogSnapshot } = await import('/tests/features/catalog/native-fixture.ts')
    const fixture = syntheticCatalogSnapshot([catalogPairFixture('resistor', 0, {
      mpn: 'SYNTHETIC-RESISTOR-100', specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1, tcrPpmPerC: 100 }
    })], { generation: 3, snapshotKey: 'row-browser' })
    const prior = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, args) => cmd.startsWith('catalog_local_') ? fixture.call(cmd,args) : prior(cmd,args)
    await window.__wbGetCatalog().loadFacts(true)
    const service = window.__wbGetService()
    const { parseImport } = await import('/src/features/materials/files/parser.ts')
    const text = 'Reference,Value,MPN,Package,Tolerance,Power,Fitted,DNP\n' +
      Array.from({ length: 102 }, (_,i) => [
        'R'+(i+1), i===0 ? '100Ω' : '10kΩ', i===0 ? 'SYNTHETIC-RESISTOR-100' : '', '0603', '±1%', '0.1W',
        i===1 ? 'DNP' : 'yes', i===1 || i===2 ? 'yes' : 'no'
      ].join(',')).join('\n')
    const sheet=await parseImport(new TextEncoder().encode(text),'csv')
    const ids=await service.application.importSheet({id:'row-browser',name:'synthetic.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    await service.application.runRow(ids[0])
    const choice=await service.application.autoApply(ids[0])
    if(choice.outcome!=='selected') throw new Error('verified fixture must select: '+JSON.stringify(choice))
    await service.application.runRow(ids[3])
    const original=service.application.applyBomRows.bind(service.application)
    window.__rowApplyIds=[]
    service.application.applyBomRows=(ids,...rest)=>{window.__rowApplyIds.push([...ids]);return original(ids,...rest)}
    return ids
  })
  const selected = () => page.evaluate(async () => {
    const { materialSessionView }=await import('/src/views/tools/part-number/sessionView.ts')
    return [...materialSessionView(window.__wbGetService().workspace).bomDraft.selected]
  })
  const checkbox = i => bom.locator('label[aria-label="勾选来源第'+(i+2)+'行"]')
  const header=bom.locator('label[aria-label="当前页可选 BOM 行全选"]')
  const row = i => bom.locator('tbody tr').filter({has:page.locator('[data-bom-issue-id="'+ids[i]+'"]')})
  const target = i => page.evaluate(id => window.__wbGetService().workspace.row(id)?.selection?.fact.entry.partNumber ?? null, ids[i])
  const notice = () => bom.locator('.bom-notice')
  await test.step('102 source rows, explicit eligibility and cross-page checks',async()=>{
    assert.equal(ids.length,102)
    await checkbox(0).waitFor()
    assert.equal(await bom.getByTestId('bom-page-range').innerText(),'1–50 / 102')
    await bom.locator('.bom-paging .el-pagination__sizes .el-select').click()
    await page.getByRole('option',{name:/100.*页/}).click()
    assert.equal(await bom.getByTestId('bom-page-range').innerText(),'1–100 / 102')
    assert.equal(await target(0),'SYNTHETIC-RESISTOR-100')
    assert.equal(await checkbox(1).locator('input').isDisabled(),true)
    assert.equal(await checkbox(2).locator('input').isDisabled(),true)
    assert.match(await row(1).innerText(),/R2/)
    assert.match(await row(2).innerText(),/R3/)
    await checkbox(0).click()
    assert.equal(await bom.getByTestId('bom-apply-verified-selected').evaluate(el=>el.classList.contains('el-button--primary')),true)
    assert.equal(await header.locator('.el-checkbox__input').evaluate(el=>el.classList.contains('is-indeterminate')),true)
    await header.click()
    const firstPage=ids.slice(0,100).filter((_,i)=>i!==1&&i!==2)
    assert.deepEqual(await selected(),firstPage)
    // Locate the next pending issue from the currently focused last row of page one.
    await bom.locator('[data-bom-issue-id="'+ids[99]+'"]').focus()
    await bom.getByTestId('bom-next-issue').click()
    await page.waitForFunction(id=>document.activeElement?.getAttribute('data-bom-issue-id')===id,ids[100])
    await checkbox(100).click()
    assert.equal(await header.locator('.el-checkbox__input').evaluate(el=>el.classList.contains('is-indeterminate')),true)
    await header.click()
    assert.deepEqual(await selected(),[...firstPage,ids[100],ids[101]])
    cases.push({entry:'actual-102-row-page-eligibility-and-cross-page-focus',selected:100,excluded:[ids[1],ids[2]]})
  })
  await test.step('filter outsiders and exact runnable selected IDs',async()=>{
    await bom.getByTestId('bom-pending-only').click()
    await bom.getByTestId('bom-selection-actions').getByText(/当前筛选外已选 1 行/).waitFor()
    const all=bom.getByRole('button',{name:'选择全部筛选结果（99）'})
    await all.waitFor()
    await header.click()
    assert.deepEqual(await selected(),[ids[0]])
    await all.click()
    assert.deepEqual(new Set(await selected()),new Set(ids.filter((_,i)=>i!==1&&i!==2)))
    await bom.getByTestId('bom-apply-verified-selected').click()
    await notice().filter({hasText:'已跳过 98 行尚未匹配的目标'}).waitFor()
    assert.deepEqual(await page.evaluate(()=>window.__rowApplyIds.at(-1)),[ids[0],ids[3]])
    await bom.getByRole('button',{name:'清除勾选',exact:true}).click()
    assert.deepEqual(await selected(),[])
    assert.equal(await bom.getByTestId('bom-apply-verified-selected').isDisabled(),true)
    assert.equal(await bom.getByTestId('bom-apply-verified-selected').evaluate(el=>el.classList.contains('el-button--primary')),false)
    assert.equal(await target(0),'SYNTHETIC-RESISTOR-100')
    await bom.getByTestId('bom-filter-all').click()
    cases.push({entry:'filter-outsiders-runnable-id-fence-and-clear-checks',submitted:[ids[0],ids[3]],skipped:98})
  })
  await test.step('unmatched guidance, clear failure and retry preserve source and checked rows',async()=>{
    await row(4).getByRole('button',{name:'查看候选',exact:true}).click()
    await notice().filter({hasText:'请先执行批量匹配'}).waitFor()
    assert.equal(await bom.getByRole('dialog').count(),0)
    await row(4).getByRole('button',{name:'自动选型',exact:true}).click()
    await notice().filter({hasText:'请先执行批量匹配'}).waitFor()
    await checkbox(0).click()
    const before=await page.evaluate(id=>window.__wbGetService().workspace.row(id).source,ids[0])
    await page.evaluate(()=>{
      const app=window.__wbGetService().application
      const original=app.removeSelection.bind(app)
      let first=true
      app.removeSelection=async id=>{if(first){first=false;throw new Error('workspace-selection-superseded')}return original(id)}
    })
    const clear=bom.getByTestId('bom-clear-target-'+ids[0])
    await clear.click()
    await bom.getByRole('alert').filter({hasText:'目标已更新，请核对当前目标后重试清除'}).waitFor()
    assert.equal(await target(0),'SYNTHETIC-RESISTOR-100')
    assert.deepEqual(await selected(),[ids[0]])
    await clear.click()
    await page.waitForFunction(id=>window.__wbGetService().workspace.row(id)?.selection===null,ids[0])
    const after=await page.evaluate(id=>window.__wbGetService().workspace.row(id),ids[0])
    assert.deepEqual(after.source,before)
    assert.equal(after.selectionHistory.at(-1).fact.entry.partNumber,'SYNTHETIC-RESISTOR-100')
    assert.deepEqual(await selected(),[ids[0]])
    cases.push({entry:'clear-target-retry-preserves-source-history-and-checks',id:ids[0]})
  })
  await test.step('late real default lookup cannot revive candidate dialog',async()=>{
    await page.evaluate(()=>{
      const app=window.__wbGetService().application
      const original=app.defaultIdentity.bind(app)
      app.defaultIdentity=async id=>{
        const actual=await original(id)
        await new Promise(resolve=>{window.__rowHeld=resolve})
        return actual
      }
    })
    await row(3).getByRole('button',{name:'查看候选',exact:true}).click()
    await page.waitForFunction(()=>typeof window.__rowHeld==='function')
    await page.evaluate(async()=>{
      await window.__wbGetService().application.clear()
      window.__rowHeld()
    })
    await page.waitForFunction(()=>window.__wbGetService().workspace.current.rows.length===0)
    await page.waitForFunction(async()=>{
      const { materialSessionView }=await import('/src/views/tools/part-number/sessionView.ts')
      return materialSessionView(window.__wbGetService().workspace).activeActions.value===0
    })
    assert.equal(await bom.getByRole('dialog').count(),0)
    assert.equal(await bom.getByTestId('bom-results').count(),0)
    cases.push({entry:'held-real-computation-clear-no-dialog-revival'})
  })
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-workbench-row-receipt.json'),JSON.stringify({
    verdict:'PASS',...browserIdentity(browser),cases,pageErrors:errors
  },null,2))
})


test('workbench: lazy BOM dropdowns and typed target identities', async ({ page, browser, baseURL, tauriMock }, testInfo) => {
  const errors = []
  const cases = []
  page.on('pageerror', e => errors.push(e.message))
  await page.setViewportSize({width:1440,height:1000})
  page.setDefaultTimeout(40_000)
  test.setTimeout(180_000)
  await tauriMock(()=>{
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    return {invoke:async cmd=>{
      if(cmd==='plugin:app|version') return 'browser-bridge'
      if(cmd==='plugin:event|listen') return 1
      if(cmd==='catalog_local_hold') return 'fixture-empty'
      if(cmd==='catalog_local_release') return null
      if(cmd==='catalog_local_summary') return {protocolVersion:'derate.catalog/1.0',generation:0,snapshotKey:'fixture-empty', projectionBytes: 0,mounts:[],history:[],counts:{draft:0,verified:0,tombstone:0}}
      return null
    }}
  })
  await page.goto(baseURL+'/tools/part-number-routing/workbench.html?route='+encodeURIComponent('/tools/part-number/selector?view=bom'),{waitUntil:'commit'})
  const bom=page.getByTestId('material-view-bom')
  await bom.waitFor()
  const ids=await page.evaluate(async()=>{
    const {getMaterialService}=await import('/src/features/materials/application-service.ts')
    const {getCatalogApplication}=await import('/src/features/catalog/index.ts')
    window.__wbGetService=getMaterialService
    const {catalogPairFixture}=await import('/tests/features/catalog/record-fixture.ts')
    const {syntheticCatalogSnapshot}=await import('/tests/features/catalog/native-fixture.ts')
    const fixture=syntheticCatalogSnapshot([catalogPairFixture('resistor',0,{
      mpn:'SYNTHETIC-RESISTOR-100-REFERENCE-PART-WITH-LONG-IDENTITY-EXACT-001',specs:{resistanceOhm:100,tolerancePercent:1,ratedPowerW:0.1,tcrPpmPerC:100}
    })],{generation:4,snapshotKey:'page-ui-fixture'})
    const prior=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=(cmd,args)=>cmd.startsWith('catalog_local_')?fixture.call(cmd,args):prior(cmd,args)
    await getCatalogApplication().loadFacts(true)
    const app=getMaterialService().application
    const probe=window.__pageOptionProbe={pages:[],manual:[],drafts:[],hold:null,held:null}
    const originalPage=app.page.bind(app)
    app.page=async (rowId,offset,limit)=>{
      probe.pages.push([rowId,offset,limit])
      const result=await originalPage(rowId,offset,limit)
      if(probe.hold===rowId){probe.hold=null; await new Promise(resolve=>{probe.held=resolve})}
      return result
    }
    const manual=app.verifyAndApplySelection.bind(app)
    app.verifyAndApplySelection=(rowId,partNumber,...rest)=>{probe.manual.push([rowId,partNumber]);return manual(rowId,partNumber,...rest)}
    const draft=app.saveDraft.bind(app)
    app.saveDraft=(rowId,decision,...rest)=>{probe.drafts.push([rowId,decision.fact.identity]);return draft(rowId,decision,...rest)}
    const {parseImport}=await import('/src/features/materials/files/parser.ts')
    const input='Reference,Value,MPN,Package,Tolerance,Power\n'+Array.from({length:102},(_,i)=>
      i===3 ? ['R4','','UNKNOWN-NO-FACTS','','',''].join(',') :
      ['R'+(i+1),i<2?'100Ω':'10kΩ',i===0?'SYNTHETIC-RESISTOR-100-REFERENCE-PART-WITH-LONG-IDENTITY-EXACT-001':'','0603','±1%','0.1W'].join(',')
    ).join('\n')
    const sheet=await parseImport(new TextEncoder().encode(input),'csv')
    const ids=await app.importSheet({id:'page-ui',name:'synthetic.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    for(const i of [0,1,2,3,100]) await app.runRow(ids[i])
    const selected=await app.autoApply(ids[0])
    if(selected.outcome!=='selected') throw Error('fixture must select: '+JSON.stringify(selected))
    probe.hold=ids[0]
    return ids
  })
  const row=i=>bom.locator('tbody tr').filter({has:page.locator('[data-bom-issue-id="'+ids[i]+'"]')})
  const input=i=>row(i).locator('.bom-target-select-wrap input[role="combobox"]')
  const wrapper=i=>row(i).locator('.bom-target-select-wrap .el-select__wrapper')
  const popper=()=>page.locator('.bom-target-popper:visible')
  const calls=()=>page.evaluate(()=>window.__pageOptionProbe.pages)
  const target=i=>page.evaluate(id=>window.__wbGetService().workspace.row(id)?.selection?.fact.entry.partNumber??null,ids[i])
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const waitIdle=()=>page.waitForFunction(async()=>{
    const {materialSessionView}=await import('/src/views/tools/part-number/sessionView.ts')
    return materialSessionView(window.__wbGetService().workspace).activeActions.value===0
  })
  await test.step('first view and focus/Tab read zero; fallback selection cannot become manual MPN',async()=>{
    await input(0).waitFor()
    assert.equal(await bom.getByTestId('bom-page-range').innerText(),'1–50 / 102')
    await bom.locator('.bom-paging .el-pagination__sizes .el-select').click()
    await page.getByRole('option',{name:/100.*页/}).click()
    assert.equal(await bom.getByTestId('bom-page-range').innerText(),'1–100 / 102')
    await settle()
    const selectedLabel=row(0).locator('.bom-selected-label')
    assert.equal(await selectedLabel.innerText(),'SYNTHETIC-RESISTOR-100-REFERENCE-PART-WITH-LONG-IDENTITY-EXACT-001')
    const selectedGeometry=await selectedLabel.evaluate(el=>{
      const label=el.getBoundingClientRect(),wrapper=el.closest('.el-select__wrapper').getBoundingClientRect()
      return {labelTop:label.top,labelBottom:label.bottom,wrapperTop:wrapper.top,wrapperBottom:wrapper.bottom,scroll:el.scrollWidth,width:el.clientWidth}
    })
    assert.ok(selectedGeometry.labelTop>=selectedGeometry.wrapperTop && selectedGeometry.labelBottom<=selectedGeometry.wrapperBottom,'selected long MPN must fit wrapper height')
    assert.ok(selectedGeometry.labelTop-selectedGeometry.wrapperTop<=10,'selected label must not be pushed down by an empty input row')

    assert.deepEqual(await calls(),[])
    await input(0).focus()
    await page.keyboard.press('Tab')
    await input(1).focus()
    await page.keyboard.press('Tab')
    await settle()
    assert.deepEqual(await calls(),[])
    await wrapper(0).click()
    await page.waitForFunction(()=>typeof window.__pageOptionProbe.held==='function')
    const fallback=popper().getByRole('option',{name:'SYNTHETIC-RESISTOR-100-REFERENCE-PART-WITH-LONG-IDENTITY-EXACT-001',exact:true})
    await fallback.waitFor()
    await fallback.click()
    assert.equal(await target(0),'SYNTHETIC-RESISTOR-100-REFERENCE-PART-WITH-LONG-IDENTITY-EXACT-001')
    assert.deepEqual(await page.evaluate(()=>window.__pageOptionProbe.manual),[])
    await page.evaluate(()=>{const done=window.__pageOptionProbe.held;window.__pageOptionProbe.held=null;done()})
    await settle()
    await wrapper(0).click()
    await popper().getByRole('option').first().waitFor()
    assert.ok(await popper().getByRole('option').count()<=8)
    await page.keyboard.press('Escape')
    assert.deepEqual(await calls(),[[ids[0],0,8]])
    cases.push({entry:'zero-initial-focus-tab-fallback-and-cached-reopen',reads:1})
  })
  await test.step('real candidate click carries identity, typed MPN carries string, keyboard opens lazily',async()=>{
    await input(1).focus()
    await page.keyboard.press('ArrowDown')
    await popper().getByRole('option').first().waitFor()
    await page.waitForFunction(id=>window.__pageOptionProbe.pages.some(c=>c[0]===id),ids[1])
    const picked=popper().getByRole('option').filter({hasText:'SYNTHETIC-RESISTOR-100-REFERENCE-PART-WITH-LONG-IDENTITY-EXACT-001'}).first()
    await picked.waitFor()
    await picked.click()
    await waitIdle()
    assert.equal(await target(1),'SYNTHETIC-RESISTOR-100-REFERENCE-PART-WITH-LONG-IDENTITY-EXACT-001')
    const recorded=await page.evaluate(()=>window.__pageOptionProbe.drafts)
    assert.equal(recorded.length,1)
    assert.equal(recorded[0][0],ids[1])
    assert.notEqual(recorded[0][1],'SYNTHETIC-RESISTOR-100-REFERENCE-PART-WITH-LONG-IDENTITY-EXACT-001')
    assert.deepEqual(await page.evaluate(()=>window.__pageOptionProbe.manual),[])
    await wrapper(2).click()
    await popper().getByRole('option').first().waitFor()
    await page.waitForFunction(id=>window.__pageOptionProbe.pages.some(c=>c[0]===id),ids[2])
    assert.ok(await popper().getByRole('option').count()<=8)
    await input(2).fill('GR0603F10KT5G00')
    await input(2).press('Enter')
    await waitIdle()
    assert.deepEqual(await page.evaluate(()=>window.__pageOptionProbe.manual),[[ids[2],'GR0603F10KT5G00']])
    assert.equal(await target(2),'GR0603F10KT5G00')
    assert.deepEqual(await calls(),[[ids[0],0,8],[ids[1],0,8],[ids[2],0,8]])
    cases.push({entry:'three-opened-rows-three-bounded-reads-real-identity-and-manual',reads:3})
  })
  await test.step('empty pool makes no request; changing page discards held old reply',async()=>{
    await wrapper(3).click()
    await settle()
    assert.equal((await calls()).length,3)
    await page.keyboard.press('Escape')
    await bom.getByRole('button',{name:'下一页'}).click()
    await input(100).waitFor()
    await page.evaluate(id=>window.__pageOptionProbe.hold=id,ids[100])
    await wrapper(100).click()
    await page.waitForFunction(()=>typeof window.__pageOptionProbe.held==='function')
    await page.keyboard.press('Escape')
    await bom.getByRole('button',{name:'上一页'}).click()
    await input(0).waitFor()
    await page.evaluate(()=>{const done=window.__pageOptionProbe.held;window.__pageOptionProbe.held=null;done()})
    await settle()
    await wrapper(0).click()
    await popper().getByRole('option').first().waitFor()
    await page.waitForFunction(()=>window.__pageOptionProbe.pages.length===5)
    await page.keyboard.press('Escape')
    await bom.getByRole('button',{name:'下一页'}).click()
    await wrapper(100).click()
    await popper().getByRole('option').first().waitFor()
    await page.waitForFunction(()=>window.__pageOptionProbe.pages.length===6)
    assert.deepEqual((await calls()).slice(3),[[ids[100],0,8],[ids[0],0,8],[ids[100],0,8]])
    cases.push({entry:'empty-pool-zero-and-held-old-page-not-reused',reads:(await calls()).length})
  })
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-workbench-page-ui-receipt.json'),JSON.stringify({
    verdict:'PASS',...browserIdentity(browser),cases,pageErrors:errors,calls:await calls()
  },null,2))
})

test('workbench: BOM result-first container, source copy and detail keyboard return', async ({ page, browser, baseURL, tauriMock }, testInfo) => {
  test.setTimeout(180_000)
  page.setDefaultTimeout(20_000)
  const cases = [], errors = []
  page.on('pageerror', e => errors.push(e.message))
  await tauriMock(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    const probe = window.__bomLayoutProbe = { hold: false, held: null, copies: [] }
    const NativeWorker = window.Worker
    window.Worker = class extends NativeWorker {
      constructor(url, options) { super(url, options); this.business = String(url).includes('/materials/worker') }
      postMessage(message, ...transfer) {
        if (this.business && message?.protocol === 1 && message.operation === 'run' && probe.hold) {
          probe.hold = false
          probe.held = () => super.postMessage(message, ...transfer)
          return
        }
        return super.postMessage(message, ...transfer)
      }
    }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { probe.copies.push(text) } } })
    return { invoke: async cmd => {
      if (cmd === 'plugin:app|version') return 'browser-bridge'
      if (cmd === 'plugin:event|listen') return 1
      if (cmd === 'catalog_local_hold') return 'fixture-empty'
      if (cmd === 'catalog_local_release') return null
      if (cmd === 'catalog_local_summary') return {
        protocolVersion: 'derate.catalog/1.0', generation: 0, snapshotKey: 'fixture-empty', projectionBytes: 0,
        mounts: [], history: [], counts: { draft: 0, verified: 0, tombstone: 0 }
      }
      return null
    } }
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1024, height: 680 })
  await page.goto(baseURL + '/tools/part-number-routing/workbench.html?route=' +
    encodeURIComponent('/tools/part-number/selector?view=bom'), { waitUntil: 'commit' })
  const bom = page.getByTestId('material-view-bom')
  await bom.waitFor()
  await page.waitForFunction(() => window.__wbReady === true)
  const mpn = 'BOM-LAYOUT-100R-LONG-IDENTITY-REVIEW-0001'
  const rawCells = ['R1','100Ω',mpn,'0603','±1%','0.1W','yes','no','Long original source; exact text retained and copied']
  const ids = await page.evaluate(async ({ mpn, rawCells }) => {
    const { getMaterialService } = await import('/src/features/materials/application-service.ts')
    const { getCatalogApplication } = await import('/src/features/catalog/index.ts')
    const { catalogPairFixture } = await import('/tests/features/catalog/record-fixture.ts')
    const { syntheticCatalogSnapshot } = await import('/tests/features/catalog/native-fixture.ts')
    const { parseImport } = await import('/src/features/materials/files/parser.ts')
    const { setLocale } = await import('/src/composables/useLocale.ts')
    const { setTheme } = await import('/src/composables/useDesktopTheme.ts')
    const { materialSessionView } = await import('/src/views/tools/part-number/sessionView.ts')
    const fixture = syntheticCatalogSnapshot([catalogPairFixture('resistor', 0, {
      mpn, specs: { resistanceOhm: 100, tolerancePercent: 1, ratedPowerW: 0.1, tcrPpmPerC: 100 }
    })], { generation: 3, snapshotKey: 'bom-layout-browser' })
    const prior = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, args) => cmd.startsWith('catalog_local_') ? fixture.call(cmd,args) : prior(cmd,args)
    await getCatalogApplication().loadFacts(true)
    const service = getMaterialService()
    window.__bomLayout = { service, setLocale, setTheme, view: materialSessionView(service.workspace) }
    setLocale('en-US'); setTheme('dark')
    const rows = [rawCells, ['R2','10kΩ','','0603','±1%','0.1W','no','yes','excluded'],
      ['R3','10kΩ','','0603','±1%','0.1W','yes','yes','conflict'],
      ['R4','10kΩ','','0603','±1%','0.1W','yes','no','ordinary draft']]
    const csv = ['Reference,Value,MPN,Package,Tolerance,Power,Fitted,DNP,Description', ...rows.map(row => row.join(','))].join('\n')
    const sheet = await parseImport(new TextEncoder().encode(csv), 'csv')
    const ids = await service.application.importSheet({id:'bom-layout-browser',name:'synthetic.csv',sha256:'d'.repeat(64),format:'csv',evidence:{}},sheet,'resistor')
    await service.application.runRow(ids[0])
    const chosen = await service.application.autoApply(ids[0])
    if (chosen.outcome !== 'selected') throw Error('fixture must select: ' + JSON.stringify(chosen))
    return ids
  }, { mpn, rawCells })
  const textarea = bom.getByRole('textbox', {name:'BOM text input'})
  const row = i => bom.locator('tbody tr').filter({has:page.locator('[data-bom-issue-id="'+ids[i]+'"]')})
  const stable = async () => { await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) }) }
  const expand = bom.getByRole('button', {name:'Expand input',exact:true})
  const collapse = bom.getByRole('button', {name:'Collapse input',exact:true})
  await test.step('single accessible paste/drop surface and native button', async () => {
    assert.equal(await textarea.evaluate(el=>el.closest('button,[role=button]')),null)
    assert.equal(await bom.locator('.bom-upload').count(),1)
    const picker = bom.getByTestId('bom-select-file')
    await picker.focus()
    assert.equal(await picker.evaluate(el=>document.activeElement===el),true)
    await bom.getByRole('button',{name:'Formats and examples',exact:true}).click()
    const uploadFormat = page.getByText('Upload file format',{exact:true})
    await uploadFormat.waitFor({state:'visible'})
    assert.equal(await uploadFormat.isVisible(),true)
    await page.keyboard.press('Escape')
    cases.push({entry:'unified-drop-paste-and-single-format-example-help'})
  })
  await test.step('actual widths and primary controls without horizontal scrolling', async () => {
    await collapse.click()
    await textarea.waitFor({state:'hidden'})
    const measure = async (label, viewport, locale, theme) => {
      await page.setViewportSize(viewport)
      await page.evaluate(({locale,theme})=>{window.__bomLayout.setLocale(locale);window.__bomLayout.setTheme(theme)},{locale,theme})
      await stable()
      const state = await row(0).evaluate(tr => {
        const wrap=tr.closest('.el-scrollbar__wrap')
        const table=tr.closest('.el-table')
        const cols=[...tr.cells].map(cell=>({left:cell.getBoundingClientRect().left,right:cell.getBoundingClientRect().right,width:cell.getBoundingClientRect().width}))
        const controls=[...tr.querySelectorAll('button')].filter(el=>el.textContent.trim()).map(el=>({name:el.textContent.trim(),left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right}))
        return {width:table.clientWidth,client:wrap.clientWidth,scroll:wrap.scrollWidth,scrollLeft:wrap.scrollLeft,body:document.documentElement.scrollWidth,viewport:innerWidth,cols,controls,wrapLeft:wrap.getBoundingClientRect().left,wrapRight:wrap.getBoundingClientRect().right}
      })
      assert.equal(state.cols.length,6)
      assert.ok(state.scroll <= state.client+1, JSON.stringify(state))
      assert.ok(state.body<=state.viewport+1,JSON.stringify(state))
      assert.equal(state.scrollLeft,0)
      assert.ok(state.cols.every(c=>c.left>=state.wrapLeft-1&&c.right<=state.wrapRight+1),JSON.stringify(state))
      assert.ok(state.controls.length>=2&&state.controls.every(c=>c.left>=state.wrapLeft&&c.right<=state.wrapRight),JSON.stringify(state))
      const primary = await bom.getByTestId('bom-next-issue').evaluate(el => {
        const rect=el.getBoundingClientRect()
        const actions=[...el.closest('.bom-panel').querySelectorAll('[data-testid="bom-batch-match"],[data-testid="bom-next-issue"],[data-testid="bom-apply-verified-selected"],[data-testid="bom-workspace-actions"]')].map(button=>{
          const r=button.getBoundingClientRect()
          return {id:button.dataset.testid,primary:button.classList.contains('el-button--primary'),left:r.left,right:r.right,width:r.width,disabled:button.disabled??false}
        })
        const sidebar=document.querySelector('.ws-sidebar').getBoundingClientRect()
        return {primary:el.classList.contains('el-button--primary'),x:rect.x,sidebarWidth:sidebar.width,actions}
      })
      assert.equal(primary.primary,true,JSON.stringify(primary))
      assert.equal(primary.actions.length,4,JSON.stringify(primary))
      assert.ok(primary.actions.every(button=>button.width>0&&button.left>=0&&button.right<=viewport.width+1),JSON.stringify(primary))
      assert.equal(primary.actions.find(action=>action.id==='bom-apply-verified-selected').primary,false)
      assert.equal(primary.actions.find(action=>action.id==='bom-apply-verified-selected').disabled,true)
      assert.equal(primary.actions.find(action=>action.id==='bom-batch-match').primary,false)
      cases.push({entry:'container-'+label,...state,phase:primary})
      await page.screenshot({path:path.join(receiptDirectory(testInfo),'bom-'+label+'.png')})
    }
    const appearances = async (label, viewport) => {
      for (const locale of ['zh-CN','en-US'])
        for (const theme of ['light','dark'])
          await measure(label+'-'+locale+'-'+theme, viewport, locale, theme)
    }
    await appearances('1024',{width:1024,height:680})
    await appearances('1280',{width:1280,height:800})
    await appearances('1281-expanded',{width:1281,height:800})
    await page.locator('.ws-sidebar .ws-toggle').click()
    await appearances('1281-collapsed',{width:1281,height:800})
    await page.locator('.ws-sidebar .ws-toggle').click()
    await appearances('1440',{width:1440,height:1000})
  })
  await test.step('honest filters, keyboard menu and exact long source/MPN copy', async () => {
    assert.match(await bom.getByTestId('bom-filter-all').innerText(),/4/)
    assert.match(await bom.getByTestId('bom-pending-only').innerText(),/2/)
    assert.match(await bom.getByTestId('bom-filter-abnormal').innerText(),/1/)
    assert.match(await bom.getByTestId('bom-filter-overlap').innerText(),/overlap/)
    await bom.getByTestId('bom-filter-abnormal').locator('input').check()
    assert.equal(await row(2).count(),1)
    assert.equal(await row(0).count(),0)
    await bom.getByTestId('bom-filter-abnormal').locator('input').press('ArrowLeft')
    assert.equal(await bom.getByTestId('bom-pending-only').locator('input').isChecked(),true)
    await bom.getByTestId('bom-next-issue').click()
    assert.match(await page.evaluate(()=>document.activeElement?.getAttribute('data-bom-issue-id')),/^bom-layout-browser:/)
    await bom.getByTestId('bom-filter-all').locator('input').check()
    const menu = row(0).getByRole('button',{name:'More actions',exact:true})
    await menu.focus()
    await menu.press('Enter')
    const full = page.getByRole('menuitem',{name:'View full source and part number'})
    await full.waitFor()
    await page.waitForFunction(()=>['menu','menuitem'].includes(document.activeElement?.getAttribute('role')))
    await page.keyboard.press('End')
    await page.waitForFunction(()=>document.activeElement?.textContent.trim()==='View full source and part number')
    assert.equal(await full.evaluate(el=>el===document.activeElement),true)
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog',{name:'View full source and part number'})
    await dialog.waitFor()
    assert.equal(await dialog.getByTestId('bom-full-raw').textContent(),rawCells.join('\t'))
    assert.equal(await dialog.getByTestId('bom-full-mpn').textContent(),mpn)
    await dialog.getByTestId('bom-copy-raw').click()
    await dialog.getByTestId('bom-copy-mpn').click()
    assert.deepEqual(await page.evaluate(()=>window.__bomLayoutProbe.copies),[rawCells.join('\t'),mpn])
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await page.waitForFunction(()=>document.activeElement?.hasAttribute('data-bom-menu-id'))
    cases.push({entry:'filter-overlap-native-arrows-keyboard-menu-exact-copy-and-focus'})
  })
  await test.step('candidate evidence visible above modal and returns exact focus', async () => {
    const open = row(0).getByRole('button',{name:'View candidates',exact:true})
    await open.click()
    const dialog = page.getByRole('dialog',{name:'BOM row candidates'})
    await dialog.waitFor()
    const trigger = dialog.getByTestId('candidate-detail').first()
    await trigger.click()
    const aside = dialog.getByTestId('details-aside')
    await aside.waitFor()
    const close = aside.getByRole('button',{name:'Close details',exact:true})
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Close details')
    assert.equal(await close.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}),true)
    await close.click()
    await aside.waitFor({state:'hidden'})
    await page.waitForFunction(()=>document.activeElement?.getAttribute('data-testid')==='candidate-detail')
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await page.waitForFunction(()=>document.activeElement?.textContent.trim()==='View candidates')
    assert.equal(await open.evaluate(el=>document.activeElement===el),true)
    cases.push({entry:'bom-detail-modal-owner-visible-and-exact-two-stage-focus'})
  })
  await test.step('complete batch collapses only current draft, failed and newer text stay editable', async () => {
    await page.evaluate(async()=>window.__bomLayout.service.application.clear())
    await textarea.waitFor({ state: 'visible' })
    await textarea.fill(mpn)
    await bom.getByRole('button',{name:'Batch match',exact:true}).click()
    await page.waitForFunction(()=>window.__bomLayout.view.activeActions.value===0&&window.__bomLayout.service.workspace.current.rows.length===1)
    await textarea.waitFor({state:'hidden'})
    assert.equal(await page.evaluate(()=>window.__bomLayout.view.bomDraft.text),mpn)
    await expand.click()
    await textarea.fill('100Ω 0603 ±1% 0.1W')
    await page.evaluate(()=>window.__bomLayoutProbe.hold=true)
    await bom.getByRole('button',{name:'Batch match',exact:true}).click()
    const replaceDialog = page.getByRole('dialog',{name:'Replace pasted BOM rows and match again?'})
    await replaceDialog.waitFor()
    assert.match(await replaceDialog.innerText(), /1 previously pasted rows.*clear selections or confirmation history on 1/)
    await replaceDialog.getByRole('button',{name:'Replace and match'}).click()
    await replaceDialog.waitFor({state:'hidden'})
    await page.waitForFunction(()=>Boolean(window.__bomLayoutProbe.held))
    await textarea.fill('New unsubmitted draft')
    await page.evaluate(()=>window.__bomLayoutProbe.held())
    await page.waitForFunction(()=>window.__bomLayout.view.activeActions.value===0)
    await textarea.waitFor({state:'visible'})
    assert.equal(await textarea.isVisible(),true)
    assert.equal(await textarea.inputValue(),'New unsubmitted draft')
    cases.push({entry:'real-complete-and-held-batch-draft-preservation'})
  })
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-workbench-bom-layout-receipt.json'),JSON.stringify({verdict:'PASS',...browserIdentity(browser),cases,pageErrors:errors},null,2))
})

test('workbench: physical MLCC form and CSV through real Worker', async ({page, browser, baseURL, tauriMock}, testInfo) => {
  const errors = []
  page.on('pageerror', e=>errors.push(e.message))
  page.setDefaultTimeout(40000)
  test.setTimeout(180000)
  await page.setViewportSize({width:1440,height:1000})
  await tauriMock(()=>{
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    return {invoke:async cmd=>{
      if(cmd==='plugin:app|version') return 'browser-bridge'
      if(cmd==='plugin:event|listen') return 1
      if(cmd==='catalog_local_hold') return 'fixture-empty'
      if(cmd==='catalog_local_release') return null
      if(cmd==='catalog_local_summary') return {protocolVersion:'derate.catalog/1.0',generation:0,snapshotKey:'fixture-empty',projectionBytes:0,mounts:[],history:[],counts:{draft:0,verified:0,tombstone:0}}
      return null
    }}
  })
  await page.goto(baseURL+'/tools/part-number-routing/workbench.html?route='+encodeURIComponent('/tools/part-number/selector?view=mlcc'),{waitUntil:'commit'})
  const spec=page.getByTestId('material-view-spec')
  await spec.waitFor()
  const packages=['0603','1808','2220','01005']
  await page.evaluate(async packages=>{
    const {getMaterialService}=await import('/src/features/materials/application-service.ts')
    const {getCatalogApplication}=await import('/src/features/catalog/index.ts')
    const {catalogPairFixture}=await import('/tests/features/catalog/record-fixture.ts')
    const {syntheticCatalogSnapshot}=await import('/tests/features/catalog/native-fixture.ts')
    const fixture=syntheticCatalogSnapshot(packages.map((pkg,index)=>catalogPairFixture('mlcc',index,{
      mpn:'SYNTHETIC-CAP-'+pkg,packageCode:pkg,lifecycleStatus:'active',
      specs:{capacitanceF:1e-7,tolerancePercent:10,ratedVoltageV:50,dielectric:'X7R'}
    })),{generation:4,snapshotKey:'size-fixture'})
    const prior=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=(cmd,args)=>cmd.startsWith('catalog_local_')?fixture.call(cmd,args):prior(cmd,args)
    await getCatalogApplication().loadFacts(true)
    window.__sizeService=getMaterialService()
    const {materialSessionView}=await import('/src/views/tools/part-number/sessionView.ts')
    window.__sizeRun=()=>materialSessionView(window.__sizeService.workspace).categoryRuns.mlcc.match?.view
  },packages)
  const results=[]
  await spec.getByPlaceholder('如 100nF / 10uF / 100pF').fill('100nF')
  for (const pkg of packages) {
    await spec.locator('.el-form-item').filter({hasText:'封装'}).locator('.el-select__wrapper').click()
    await page.getByRole('option',{name:pkg,exact:true}).click()
    await spec.getByRole('button',{name:'匹配选型',exact:true}).click()
    await page.waitForFunction(pkg=>window.__sizeRun()?.request?.package===pkg && window.__sizeRun()?.complete===true,pkg)
    const rows=spec.getByTestId('candidate-results')
    await rows.getByText('SYNTHETIC-CAP-'+pkg,{exact:true}).waitFor()
    for(const other of packages.filter(v=>v!==pkg)) assert.equal(await rows.getByText('SYNTHETIC-CAP-'+other,{exact:true}).count(),0)
    const run=await page.evaluate(()=>window.__sizeRun())
    assert.equal(run.blocked,false)
    results.push({kind:'real-form-worker',pkg,request:run.request.package,matchingFixture:'SYNTHETIC-CAP-'+pkg})
  }
  const csv=await page.evaluate(async packages=>{
    const {parseImport}=await import('/src/features/materials/files/parser.ts')
    const sheet=await parseImport(new TextEncoder().encode('Reference,Value,Footprint\n'+packages.map((pkg,i)=>'C'+(i+1)+',100nF,'+pkg).join('\n')),'csv')
    const app=window.__sizeService.application
    const ids=await app.importSheet({id:'size-browser',name:'synthetic.csv',sha256:'e'.repeat(64),format:'csv',evidence:{}},sheet,'mlcc')
    const output=[]
    for(const id of ids){
      const view=await app.runRow(id)
      const row=window.__sizeService.workspace.row(id)
      const page=await app.page(id,0,200)
      output.push({request:view.request?.package,committed:row.request?.package,blocked:view.blocked,fixtures:page.filter(d=>d.fact.entry.partNumber.startsWith('SYNTHETIC-CAP-')).map(d=>d.fact.entry.partNumber)})
    }
    return output
  },packages)
  assert.deepEqual(csv,packages.map(pkg=>({request:pkg,committed:pkg,blocked:false,fixtures:['SYNTHETIC-CAP-'+pkg]})))
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-size-receipt.json'),JSON.stringify({...browserIdentity(browser),results,csv},null,2))
})

test('workbench: BOM current attempt, retained target and complete review reasons', async ({page,browser,baseURL,tauriMock},testInfo)=>{
  test.setTimeout(180000)
  page.setDefaultTimeout(30000)
  await page.setViewportSize({width:1440,height:1000})
  const errors=[],cases=[]
  page.on('pageerror',error=>errors.push(error.message))
  await tauriMock(()=>{
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    window.__rowReviewExports=[]
    return {invoke:async(cmd,args)=>{
      if(cmd==='plugin:app|version')return 'browser-bridge'
      if(cmd==='plugin:event|listen')return 1
      if(cmd==='catalog_local_hold')return 'fixture-empty'
      if(cmd==='catalog_local_release')return null
      if(cmd==='catalog_local_summary')return {protocolVersion:'derate.catalog/1.0',generation:0,snapshotKey:'fixture-empty',projectionBytes:0,mounts:[],history:[],counts:{draft:0,verified:0,tombstone:0}}
      if(cmd==='material_file_export'){
        window.__rowReviewExports.push(Array.from(args instanceof Uint8Array?args:new Uint8Array(args)))
        return true
      }
      return null
    }}
  })
  await page.goto(baseURL+'/tools/part-number-routing/workbench.html?route='+encodeURIComponent('/tools/part-number/selector?view=bom'),{waitUntil:'commit'})
  const bom=page.getByTestId('material-view-bom')
  await bom.waitFor()
  const ids=await page.evaluate(async()=>{
    const {getMaterialService}=await import('/src/features/materials/application-service.ts')
    const {getCatalogApplication}=await import('/src/features/catalog/index.ts')
    const {catalogPairFixture}=await import('/tests/features/catalog/record-fixture.ts')
    const {syntheticCatalogSnapshot}=await import('/tests/features/catalog/native-fixture.ts')
    const fixture=syntheticCatalogSnapshot([catalogPairFixture('resistor',0,{
      mpn:'SYNTHETIC-REVIEW-100',specs:{resistanceOhm:100,tolerancePercent:1,ratedPowerW:0.1,tcrPpmPerC:100}
    })],{generation:3,snapshotKey:'row-review-fixture'})
    const prior=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=(cmd,args)=>cmd.startsWith('catalog_local_')?fixture.call(cmd,args):prior(cmd,args)
    await getCatalogApplication().loadFacts(true)
    const service=window.__reviewService=getMaterialService()
    const {parseImport}=await import('/src/features/materials/files/parser.ts')
    const source='Reference,Qty,Value,Footprint,Comment,MPN\nR1,1,100Ω,0603,,SYNTHETIC-REVIEW-100\nR2,1,100Ω,0603,,SYNTHETIC-REVIEW-100\n"R3,R3",3,10k,0603,unmapped,\nR5-R4,2,10k,0603,,'
    const sheet=await parseImport(new TextEncoder().encode(source),'csv')
    window.__reviewSource=sheet.rows
    const ids=await service.application.importSheet({id:'row-review',name:'fixture.csv',sha256:'a'.repeat(64),format:'csv',evidence:{}},sheet,'resistor',{},'kicad')
    for (const id of ids.slice(0,2)){
      await service.application.runRow(id)
      const chosen=await service.application.autoApply(id)
      if(chosen.outcome!=='selected')throw new Error('verified fixture must select '+JSON.stringify(chosen))
    }
    return ids
  })
  const row=i=>bom.locator('tbody tr').filter({has:page.locator('[data-bom-issue-id="'+ids[i]+'"]')})
  const state=i=>row(i).locator('.bom-status')
  for(const i of [0,1])assert.equal(await state(i).getAttribute('data-trust-tone'),'verified')
  const singleFailure=await page.evaluate(async id=>{
    const app=window.__reviewService.application,port=app.computation
    const original=port.run.bind(port)
    port.run=()=>Promise.reject(new Error('synthetic-single-worker-failure'))
    try {await app.runRow(id);throw new Error('expected single-row failure')}
    catch(error){return error.message}
    finally{port.run=original}
  },ids[0])
  assert.equal(singleFailure,'synthetic-single-worker-failure')
  await page.waitForFunction(id=>document.querySelector('[data-bom-issue-id="'+id+'"]')?.getAttribute('data-trust-tone')==='warning',ids[0])
  assert.equal(await state(0).getAttribute('data-bom-abnormal'),'true')
  assert.match(await state(0).innerText(),/保留/)
  assert.equal(await row(0).locator('.bom-candidate-count').count(),0)
  await bom.getByTestId('bom-pending-only').click()
  await row(0).waitFor()
  await bom.getByTestId('bom-filter-all').click()
  await page.evaluate(async id=>{await window.__reviewService.application.runRow(id)},ids[0])
  await page.waitForFunction(id=>document.querySelector('[data-bom-issue-id="'+id+'"]')?.getAttribute('data-trust-tone')==='verified',ids[0])
  cases.push({entry:'single-worker-failure-keeps-prior-target-and-retry'})
  const failed=await page.evaluate(async ids=>{
    const app=window.__reviewService.application
    const port=app.computation
    const original=port.run.bind(port)
    let reject=true
    port.run=(...args)=>{if(reject){reject=false;return Promise.reject(new Error('synthetic-worker-transport-failure'))}return original(...args)}
    try {return (await app.runBomBatch('',null,ids.slice(0,2))).summary}
    finally{port.run=original}
  },ids)
  assert.equal(failed.failed,1);assert.equal(failed.unprocessed,1)
  await page.waitForFunction(ids=>ids.slice(0,2).every(id=>document.querySelector('[data-bom-issue-id="'+id+'"]')?.getAttribute('data-trust-tone')==='warning'),ids)
  for(const i of [0,1]){
    assert.equal(await state(i).getAttribute('data-bom-abnormal'),'true')
    assert.match(await state(i).innerText(),/保留/)
    assert.match(await row(i).innerText(),/SYNTHETIC-REVIEW-100/)
    assert.equal(await row(i).locator('.bom-candidate-count').count(),0)
  }
  await bom.getByTestId('bom-pending-only').click()
  assert.equal(await bom.locator('tbody tr').count(),4)
  await bom.getByTestId('bom-filter-abnormal').click()
  assert.equal(await bom.locator('tbody tr').count(),4)
  cases.push({entry:'failed-unprocessed-old-verified-pending-abnormal',summary:failed})
  await page.evaluate(ids=>{
    const app=window.__reviewService.application,port=app.computation
    const original=port.run.bind(port)
    port.run=async (...args)=>{
      const result=await original(...args)
      await new Promise(resolve=>{window.__rowCancelRelease=resolve})
      return result
    }
    window.__rowCancelled=app.runBomBatch('',null,ids.slice(0,2)).finally(()=>{port.run=original})
  },ids)
  await page.waitForFunction(()=>typeof window.__rowCancelRelease==='function')
  const cancelled=await page.evaluate(async id=>{
    window.__reviewService.application.cancel(id)
    window.__rowCancelRelease()
    return (await window.__rowCancelled).summary
  },ids[0])
  assert.equal(cancelled.cancelled,2)
  await page.waitForFunction(ids=>ids.slice(0,2).every(id=>document.querySelector('[data-bom-issue-id="'+id+'"]')?.textContent.includes('已取消')),ids)
  for(const i of [0,1])assert.equal(await state(i).getAttribute('data-trust-tone'),'warning')
  cases.push({entry:'cancelled-old-verified',summary:cancelled})
  await page.evaluate(async ids=>{
    const app=window.__reviewService.application
    for(const id of ids.slice(0,2))await app.runRow(id)
    const {setLocale}=await import('/src/composables/useLocale.ts')
    setLocale('en-US')
  },ids)
  await page.waitForFunction(ids=>ids.slice(0,2).every(id=>!document.querySelector('[data-bom-issue-id="'+id+'"]')),ids)
  assert.equal(await bom.locator('tbody tr').count(),2)
  await bom.getByTestId('bom-filter-all').click()
  for(const i of [0,1])assert.equal(await state(i).getAttribute('data-trust-tone'),'verified')
  cases.push({entry:'successful-retry-clears-attempt-warning'})
  await row(2).getByRole('button',{name:'More actions',exact:true}).click()
  await page.getByRole('menuitem',{name:'View full source and part number',exact:true}).click()
  const reasons=page.getByTestId('bom-full-review-reasons')
  await reasons.waitFor()
  assert.match(await reasons.innerText(),/Comment column mapping/)
  assert.match(await reasons.innerText(),/Duplicate or overlapping reference designators/)
  assert.match(await reasons.innerText(),/Quantity conflicts/)
  assert.match(await page.getByTestId('bom-full-raw').innerText(),/R3,R3/)
  await page.keyboard.press('Escape')
  await reasons.waitFor({state:'hidden'})
  await row(3).getByRole('button',{name:'More actions',exact:true}).click()
  await page.getByRole('menuitem',{name:'View full source and part number',exact:true}).click()
  await reasons.waitFor()
  assert.match(await reasons.innerText(),/Reference designator format/)
  await page.keyboard.press('Escape')
  await reasons.waitFor({state:'hidden'})
  await bom.getByTestId('bom-workspace-actions').click()
  await page.getByRole('menuitem',{name:'Export review sheet',exact:true}).click()
  await page.waitForFunction(()=>window.__rowReviewExports.length===1)
  const exported=await page.evaluate(async()=>{
    const bytes=Uint8Array.from(window.__rowReviewExports[0])
    const len=new DataView(bytes.buffer).getUint32(4,true)
    const {parseImport}=await import('/src/features/materials/files/parser.ts')
    const sheet=await parseImport(bytes.subarray(8+len),'csv')
    const cell=(row,name)=>row.cells.find(cell=>cell.name===name)?.display
    return {rows:sheet.rows.map(row=>({reasons:cell(row,'Review Reasons'),raw:JSON.parse(cell(row,'Source Cells'))})),source:window.__reviewSource.map(row=>row.cells)}
  })
  assert.equal(exported.rows.length,4)
  assert.match(exported.rows[2].reasons,/comment-role-ambiguous/)
  assert.match(exported.rows[2].reasons,/reference-designator-duplicate/)
  assert.match(exported.rows[2].reasons,/quantity-reference-conflict/)
  assert.match(exported.rows[3].reasons,/reference-designator-unresolved/)
  assert.deepEqual(exported.rows.map(r=>r.raw),exported.source)
  cases.push({entry:'specific-visible-all-source-reasons-and-export',codes:exported.rows.map(r=>r.reasons)})
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-bom-current-attempt-receipt.json'),JSON.stringify({...browserIdentity(browser),cases,errors},null,2))
})

// Exercise the visible BOM workflow through native IPC frames and actual Workers.
test('workbench: BOM toolbar actions and native review journey', async ({page,browser,baseURL,tauriMock},testInfo)=>{
  test.setTimeout(180_000)
  page.setDefaultTimeout(20_000)
  const errors=[],cases=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.setViewportSize({width:1024,height:680})
  await page.emulateMedia({reducedMotion:'reduce'})
  await tauriMock(()=>{
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    const probe=window.__bomUiProbe={choices:[],frames:{},chosen:0,consumed:[],exports:[],copies:[],workers:[]}
    const NativeWorker=window.Worker
    window.Worker=class extends NativeWorker {
      constructor(url,options){super(url,options);probe.workers.push(String(url))}
    }
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{probe.copies.push(value)}}})
    return {invoke:async(cmd,args)=>{
      if(cmd==='plugin:app|version')return 'browser-bridge'
      if(cmd==='plugin:event|listen')return 1
      if(cmd==='catalog_local_hold')return 'fixture-empty'
      if(cmd==='catalog_local_release')return null
      if(cmd==='catalog_local_summary')return {protocolVersion:'derate.catalog/1.0',generation:0,snapshotKey:'fixture-empty',projectionBytes:0,mounts:[],history:[],counts:{draft:0,verified:0,tombstone:0}}
      if(cmd==='material_file_choose'){probe.chosen++;return probe.choices.shift()??null}
      if(cmd==='material_file_consume'){probe.consumed.push(args.token);return probe.frames[args.token]}
      if(cmd==='material_file_export'){probe.exports.push(Array.from(args instanceof Uint8Array?args:new Uint8Array(args)));return true}
      return null
    }}
  })
  await page.goto(baseURL+'/tools/part-number-routing/workbench.html?route='+encodeURIComponent('/tools/part-number/selector?view=bom'),{waitUntil:'commit'})
  const bom=page.getByTestId('material-view-bom')
  await bom.waitFor()
  await page.waitForFunction(()=>window.__wbReady===true)
  const mpn='BOM-TOOLBAR-100R-LONG-PART-NUMBER-0001'
  const designator='R1234567890123456789012345678901234567890'
  const rawCells=[designator,'100Ω',mpn,'0603','±1%','0.1W','yes','no','Exact source; long designator and part number']
  await page.evaluate(async({mpn,rawCells})=>{
    const {setLocale}=await import('/src/composables/useLocale.ts')
    const {setTheme}=await import('/src/composables/useDesktopTheme.ts')
    const {encodeFileFrame}=await import('/src/infrastructure/material-files/frame.ts')
    const {getMaterialService}=await import('/src/features/materials/application-service.ts')
    const {getCatalogApplication}=await import('/src/features/catalog/index.ts')
    const {catalogPairFixture}=await import('/tests/features/catalog/record-fixture.ts')
    const {syntheticCatalogSnapshot}=await import('/tests/features/catalog/native-fixture.ts')
    const fixture=syntheticCatalogSnapshot([catalogPairFixture('resistor',0,{
      mpn,specs:{resistanceOhm:100,tolerancePercent:1,ratedPowerW:0.1,tcrPpmPerC:100}
    })],{generation:3,snapshotKey:'bom-toolbar-fixture'})
    const prior=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=(cmd,args)=>cmd.startsWith('catalog_local_')?fixture.call(cmd,args):prior(cmd,args)
    await getCatalogApplication().loadFacts(true)
    const probe=window.__bomUiProbe
    probe.service=getMaterialService()
    const add=async(token,text)=>{
      const bytes=new TextEncoder().encode(text)
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('')
      probe.frames[token]=encodeFileFrame({name:token+'.csv',format:'csv',sha256:hash},bytes).buffer
    }
    await add('board',['Reference,Value,MPN,Package,Tolerance,Power,Fitted,DNP,Description',
      rawCells.join(','),'R2,10kΩ,,0603,±1%,0.1W,yes,no,ordinary draft','R3,10kΩ,,0603,±1%,0.1W,no,yes,excluded'].join('\n'))
    await add('history','类别,料号,原始描述\n电阻,HISTORY-ONLY-100,original historical query')
    setLocale('en-US');setTheme('light')
  },{mpn,rawCells})
  const initial=await bom.locator('.bom-toolbar').evaluate(toolbar=>[...toolbar.querySelectorAll('button')].map(button=>({text:button.textContent.trim(),primary:button.classList.contains('el-button--primary')})))
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-bom-toolbar-initial.json'),JSON.stringify(initial,null,2))
  const batch=bom.getByTestId('bom-batch-match')
  const menu=bom.getByTestId('bom-workspace-actions')
  const primary=locator=>locator.evaluate(el=>el.classList.contains('el-button--primary'))
  const choose=token=>page.evaluate(token=>window.__bomUiProbe.choices.push(token),token)
  const openAction=async name=>{
    await menu.focus()
    await menu.press('Enter')
    const item=page.getByRole('menuitem',{name,exact:true})
    await item.waitFor()
    assert.equal(await item.isVisible(),true)
    await page.waitForFunction(()=>['menu','menuitem'].includes(document.activeElement?.getAttribute('role')))
    await page.keyboard.press('Home')
    await page.waitForFunction(()=>document.activeElement?.textContent.trim()==='Custom import')
    if(name==='Import selection results')await page.keyboard.press('ArrowDown')
    if(name==='Export review sheet')await page.keyboard.press('End')
    await page.waitForFunction(name=>document.activeElement?.textContent.trim()===name,name)
    assert.equal(await item.evaluate(el=>document.activeElement===el),true)
    await page.keyboard.press('Enter')
  }
  const input=bom.getByRole('textbox',{name:'BOM text input'})
  const results=bom.getByTestId('bom-results')
  await test.step('empty input primary and keyboard-accessible low-frequency commands',async()=>{
    assert.equal(await input.inputValue(),'')
    assert.equal(await results.count(),0)
    assert.equal(await primary(batch),true)
    assert.equal(await bom.getByRole('button',{name:'Custom import',exact:true}).count(),0)
    await menu.focus()
    await menu.press('Enter')
    await page.getByRole('menuitem',{name:'Custom import',exact:true}).waitFor()
    assert.equal(await page.getByRole('menuitem',{name:'Import selection results',exact:true}).isVisible(),true)
    await page.keyboard.press('Escape')
    await page.getByRole('menuitem',{name:'Custom import',exact:true}).waitFor({state:'hidden'})
    assert.equal(await menu.evaluate(el=>document.activeElement===el),true)
    cases.push({entry:'empty-input-primary-workspace-menu-keyboard-exit',initial})
  })
  await test.step('actual native custom import and both FileService and matching Workers',async()=>{
    await choose('board')
    await openAction('Custom import')
    const layout=page.getByRole('dialog',{name:'Read file layout'})
    await layout.getByLabel('EDA preset').selectOption('kicad')
    await layout.getByRole('button',{name:'Confirm',exact:true}).click()
    const mapping=page.getByRole('dialog',{name:'Confirm BOM column roles'})
    await mapping.getByTestId('bom-import-confirm').click()
    await bom.getByRole('status').filter({hasText:'Rows imported 3'}).waitFor()
    assert.equal(await input.isVisible(),true)
    assert.equal(await primary(batch),true)
    assert.deepEqual(await page.evaluate(()=>window.__bomUiProbe.consumed),['board'])
    assert.ok(await page.evaluate(()=>window.__bomUiProbe.workers.some(url=>url.includes('/materials/files/'))))
    await batch.click()
    await page.waitForFunction(()=>{
      const rows=window.__bomUiProbe.service.workspace.current.rows
      return rows.length===3&&rows[0].lastRun?.state==='completed'&&rows[1].lastRun?.state==='completed'&&rows[0].selection!==null
    })
    await page.waitForFunction(async()=>{
      const {materialSessionView}=await import('/src/views/tools/part-number/sessionView.ts')
      return materialSessionView(window.__bomUiProbe.service.workspace).activeActions.value===0
    })
    assert.ok(await page.evaluate(()=>window.__bomUiProbe.workers.some(url=>url.includes('/materials/worker'))))
    if(await input.isVisible())await bom.getByRole('button',{name:'Collapse input',exact:true}).click()
    await input.waitFor({state:'hidden'})
    assert.equal(await primary(batch),false)
    assert.equal(await primary(bom.getByTestId('bom-next-issue')),true)
    assert.equal(await bom.getByTestId('bom-apply-verified-selected').isDisabled(),true)
    assert.equal(await primary(bom.getByTestId('bom-apply-verified-selected')),false)
    cases.push({entry:'native-frame-mapped-file-real-match-workflow',workers:await page.evaluate(()=>window.__bomUiProbe.workers),rows:await page.evaluate(()=>window.__bomUiProbe.service.workspace.current.rows.map(r=>({state:r.lastRun?.state,trust:r.selection?.trust,excluded:r.source.eda?.excluded})))})
  })
  const ids=await page.evaluate(()=>window.__bomUiProbe.service.workspace.current.rows.map(r=>r.id))
  const row=i=>bom.locator('tbody tr').filter({has:page.locator('[data-bom-issue-id="'+ids[i]+'"]')})
  await test.step('selection scope, next issue and exact independent long-field copy',async()=>{
    await row(0).locator('label[aria-label^="Select source row"]').click()
    const apply=bom.getByTestId('bom-apply-verified-selected')
    assert.equal(await primary(apply),true)
    await bom.getByTestId('bom-pending-only').click()
    await bom.getByTestId('bom-selection-actions').getByText('1 selected outside current filter',{exact:false}).waitFor()
    await apply.click()
    await page.waitForFunction(()=>window.__bomUiProbe.service.workspace.current.rows[0].selection?.trust==='catalog-verified')
    await bom.getByRole('button',{name:'Clear checked rows',exact:true}).click()
    assert.equal(await primary(apply),false)
    const next=bom.getByTestId('bom-next-issue')
    await next.focus()
    await next.press('Enter')
    assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-bom-issue-id')),ids[1])
    await bom.getByTestId('bom-filter-all').click()
    const actions=row(0).getByRole('button',{name:'More actions',exact:true})
    await actions.focus()
    await actions.press('Enter')
    const full=page.getByRole('menuitem',{name:'View full source and part number',exact:true})
    await full.waitFor()
    await page.waitForFunction(()=>['menu','menuitem'].includes(document.activeElement?.getAttribute('role')))
    await page.keyboard.press('End')
    await page.waitForFunction(()=>document.activeElement?.textContent.trim()==='View full source and part number')
    assert.equal(await full.evaluate(el=>el===document.activeElement),true)
    await page.keyboard.press('Enter')
    const dialog=page.getByRole('dialog',{name:'View full source and part number'})
    await dialog.waitFor()
    assert.equal(await dialog.getByTestId('bom-full-designator').textContent(),designator)
    assert.equal(await dialog.getByTestId('bom-full-raw').textContent(),rawCells.join('\t'))
    assert.equal(await dialog.getByTestId('bom-full-mpn').textContent(),mpn)
    await dialog.getByTestId('bom-copy-designator').click()
    await dialog.getByTestId('bom-copy-raw').click()
    await dialog.getByTestId('bom-copy-mpn').click()
    assert.deepEqual(await page.evaluate(()=>window.__bomUiProbe.copies),[designator,rawCells.join('\t'),mpn])
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await page.waitForFunction(()=>document.activeElement?.hasAttribute('data-bom-menu-id'))
    assert.equal(await actions.evaluate(el=>document.activeElement===el),true)
    cases.push({entry:'selected-scope-keyboard-next-full-designator-source-mpn-return',designator,mpn})
  })
  await test.step('low-frequency review and historical-import use real file IO without granting trust',async()=>{
    await openAction('Export review sheet')
    await page.waitForFunction(()=>window.__bomUiProbe.exports.length===1)
    const review=await page.evaluate(async()=>{
      const {decodeFileFrame}=await import('/src/infrastructure/material-files/frame.ts')
      const {parseImport}=await import('/src/features/materials/files/parser.ts')
      const {bytes}=decodeFileFrame(Uint8Array.from(window.__bomUiProbe.exports[0]).buffer)
      const sheet=await parseImport(bytes,'csv')
      return sheet.rows.map(row=>({
        designator:row.cells.find(cell=>cell.name==='Designator')?.display,
        raw:JSON.parse(row.cells.find(cell=>cell.name==='Source Cells').display).map(cell=>cell.display)
      }))
    })
    assert.deepEqual(review.map(r=>r.designator),[designator,'R2','R3'])
    assert.deepEqual(review[0].raw,rawCells)
    await choose('history')
    await openAction('Import selection results')
    await bom.getByText(/History only. Readable 1, unsupported 0/).waitFor()
    const history=await page.evaluate(()=>window.__bomUiProbe.service.workspace.current.rows.filter(r=>r.selection?.trust==='history-only').map(r=>r.selection.fact.entry.partNumber))
    assert.deepEqual(history,['HISTORY-ONLY-100'])
    assert.deepEqual(await page.evaluate(()=>window.__bomUiProbe.consumed),['board','history'])
    cases.push({entry:'actual-review-export-and-history-import-untrusted',review,history})
  })
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-bom-workflow-journey.json'),JSON.stringify({verdict:'PASS',...browserIdentity(browser),cases,pageErrors:errors},null,2))
})


test('workbench: selection workspace pagination, filtered export and stable row identity', async ({page,browser,baseURL,tauriMock},testInfo)=>{
  test.setTimeout(180000)
  page.setDefaultTimeout(40000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.setViewportSize({width:1440,height:1000})
  await tauriMock(()=>{
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    window.__workspaceSaved=[]
    return {invoke:async (cmd,args)=>{
      if(cmd==='plugin:app|version')return 'browser-bridge'
      if(cmd==='plugin:event|listen')return 1
      if(cmd==='catalog_local_hold')return 'fixture-empty'
      if(cmd==='catalog_local_release')return null
      if(cmd==='catalog_local_summary')return {protocolVersion:'derate.catalog/1.0',generation:0,snapshotKey:'fixture-empty',projectionBytes:0,mounts:[],history:[],counts:{draft:0,verified:0,tombstone:0}}
      if(cmd==='material_file_export'){
        const bytes=ArrayBuffer.isView(args)?Array.from(new Uint8Array(args.buffer,args.byteOffset,args.byteLength)):Array.isArray(args)?args:[]
        if(!bytes.length)throw Error('expected real PBF1 export frame')
        window.__workspaceSaved.push(bytes)
        return true
      }
      return null
    }}
  })
  await page.goto(baseURL+'/tools/part-number-routing/workbench.html?route='+encodeURIComponent('/tools/part-number/selector?view=bom'),{waitUntil:'commit'})
  await page.waitForFunction(()=>window.__wbReady===true)
  const expected=await page.evaluate(async()=>{
    const {getMaterialService}=await import('/src/features/materials/application-service.ts')
    const {businessSelectionOutput}=await import('/src/features/materials/selection-output.ts')
    const {getCatalogApplication}=await import('/src/features/catalog/index.ts')
    const {useDesktopSettingsStoreWithOut}=await import('/src/features/settings/desktopSettings.ts')
    const {defaultManufacturerConfig}=await import('/src/domain/part-number/manufacturer-policy.ts')
    const s=getMaterialService()
    await getCatalogApplication().loadFacts(true)
    useDesktopSettingsStoreWithOut().applyConfig(defaultManufacturerConfig())
    await s.application.clear()
    const result=await s.application.runBomBatch(Array.from({length:51},()=> '电阻 1kΩ 0603 ±1% 0.1W').join('\n'),null,[])
    if(result.summary.completed!==51) throw Error('real Worker BOM did not complete: '+JSON.stringify(result.summary))
    const sourceRows=[...s.workspace.current.rows]
    for(const row of sourceRows){
      if(row.selection)continue
      const decisions=await s.application.page(row.id,0,8)
      if(!decisions.length)throw Error('real Worker produced no selectable draft for '+row.id)
      await s.application.saveDraft(row.id,decisions[0],'synthetic explicit per-row review')
    }
    const ids=s.workspace.current.rows.filter(row=>row.selection).map(row=>row.id)
    return {ids,summary:result.summary,output:businessSelectionOutput(s.workspace.current)}
  })
  assert.equal(expected.ids.length,51)
  assert.equal(expected.output.rows.length,51)
  await page.getByTestId('selection-drawer-toggle').click()
  const panel=page.getByTestId('selection-result-panel')
  const uiRows=panel.locator('.el-table__body-wrapper tbody tr')
  await uiRows.first().waitFor()
  assert.equal(await uiRows.count(),50)
  const scroller=panel.locator('.el-table__body-wrapper .el-scrollbar__wrap')
  const initialScroll=await scroller.evaluate(el=>{el.scrollTop=96;return el.scrollTop})
  assert.ok(initialScroll>0)
  await panel.getByTestId('selection-expand').click()
  await scroller.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  assert.equal(await scroller.evaluate(el=>el.scrollTop),initialScroll)
  await panel.getByTestId('selection-expand').click()
  assert.equal(await scroller.evaluate(el=>el.scrollTop),initialScroll)
  await panel.getByTestId('selection-pagination').locator('.btn-next').click()
  await page.waitForFunction(()=>document.querySelectorAll('[data-testid="selection-result-panel"] .el-table__body-wrapper tbody tr').length===1)
  const finalText=await uiRows.first().innerText()
  assert.match(finalText,/51/)
  await panel.getByTestId('selection-expand').click()
  assert.equal(await panel.getByTestId('selection-expand').getAttribute('aria-expanded'),'true')
  assert.equal(await uiRows.first().innerText(),finalText)
  const filter=panel.getByTestId('selection-filter')
  await filter.fill('NO-SUCH-SELECTION-ENTRY')
  await uiRows.first().waitFor({state:'detached'})
  const exported={}
  for(const format of ['csv','xlsx']){
    const beforeSave=await page.evaluate(()=>window.__workspaceSaved.length)
    await panel.getByTestId('export-button').click()
    await page.locator('.el-dropdown-menu__item:visible').filter({hasText:format.toUpperCase()}).first().click()
    await page.waitForFunction(n=>window.__workspaceSaved.length===n+1,beforeSave)
    exported[format]=await page.evaluate(async format=>{
      const {decodeFileFrame}=await import('/src/infrastructure/material-files/frame.ts')
      const {parseImport}=await import('/src/features/materials/files/parser.ts')
      const {metadata,bytes}=decodeFileFrame(Uint8Array.from(window.__workspaceSaved.at(-1)).buffer)
      const sheet=await parseImport(bytes,format,{headerRow:1})
      return {name:metadata.name,bytes:bytes.byteLength,header:sheet.header,rows:sheet.rows.map(row=>row.cells.map(cell=>cell.display))}
    },format)
    assert.equal(exported[format].name,'选型清单.'+format)
    assert.equal(exported[format].rows.length,51,JSON.stringify({format,bytes:exported[format].bytes,header:exported[format].header,rows:exported[format].rows.length}))
    assert.deepEqual(exported[format].header,expected.output.headers)
    assert.deepEqual(exported[format].rows,expected.output.rows)
  }
  await filter.fill('')
  await uiRows.first().waitFor()
  assert.equal(await uiRows.count(),50)
  await panel.getByTestId('selection-pagination').locator('.btn-next').click()
  await page.waitForFunction(()=>document.querySelectorAll('[data-testid="selection-result-panel"] .el-table__body-wrapper tbody tr').length===1)
  await uiRows.first().getByRole('button',{name:'移除',exact:true}).click()
  await page.waitForFunction(()=>document.querySelectorAll('[data-testid="selection-result-panel"] .el-table__body-wrapper tbody tr').length===50)
  const remaining=await page.evaluate(async()=>{const {getMaterialService}=await import('/src/features/materials/application-service.ts');return getMaterialService().workspace.current.rows.filter(row=>row.selection).map(row=>row.id)})
  assert.deepEqual(remaining,expected.ids.slice(0,50))
  await panel.getByTestId('selection-expand').click()
  await page.getByRole('dialog',{name:'选型结果',exact:true}).locator('.el-drawer__close-btn').click()
  await page.evaluate(async()=>{const {getMaterialService}=await import('/src/features/materials/application-service.ts');await getMaterialService().application.clear()})
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(receiptDirectory(testInfo),'browser-workbench-selection-workspace-receipt.json'),JSON.stringify({verdict:'PASS',...browserIdentity(browser),cases:[{entry:'selection-workspace-51-rows-expand-filter-export-all-delete-last-page',initialScroll,rows:51,exported:Object.fromEntries(Object.entries(exported).map(([format,value])=>[format,{bytes:value.bytes,rows:value.rows.length}])),remaining:remaining.length}]},null,2))
})
