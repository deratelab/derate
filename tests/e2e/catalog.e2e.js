'use strict'

// Real Chromium App/router/settings with simulated native IPC only.
// Driven by `pnpm verify e2e --suite catalog` (service lifecycle managed by verify.cjs).
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { test, receiptDirectory, browserIdentity } = require('./fixtures')
const ACTION_TIMEOUT_MS = Number(process.env.TAURI_VERIFY_ACTION_TIMEOUT_MS || 240_000)

test('catalog: maintenance lifecycle and validation shell isolation', async ({ page, browser, baseURL: base, tauriMock }, testInfo) => {
    const RUN_DIR = receiptDirectory(testInfo)
    const RECEIPT_PATH = path.join(RUN_DIR, 'browser-catalog-receipt.json')
    const receipt = {
      ...browserIdentity(browser),
      nativeBoundary: 'Real browser, router and Settings; simulated native IPC only.',
      cases: []
    }
    await page.setViewportSize({ width: 1366, height: 900 })
    page.setDefaultTimeout(ACTION_TIMEOUT_MS)
    const errors = []
    await page.exposeFunction('__reportCatalogViolation', (message) => errors.push(message))
    const egress = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (/^https?:$/.test(url.protocol) && url.origin !== base) {
        egress.push(url.origin)
        return route.abort()
      }
      return route.fallback()
    })
    await tauriMock(() => {
      const generatedAt = '2025-04-02T08:00:00Z'
      const sha = 'a'.repeat(64)
      const upgradedSha = 'b'.repeat(64)
      const upgradedAt = '2025-04-03T08:00:00Z'
      const highestAt = '2025-04-04T08:00:00Z'
      const fixture = (packageId, priority) => ({
        packageId,
        priority,
        version: 'v1',
        archiveSha256: sha,
        sourceId: packageId === 'deratereference-seed' ? 'embedded:' + packageId : 'external:archive:' + sha,
        usage: 'reference',
        enabled: true,
        partCount: 3,
        origin: packageId === 'deratereference-seed' ? 'embedded' : 'external',
        shadowedCount: 1,
        generatedAt
      })
      const state = (window.__catalogMaintenanceBrowser = {
        generation: 7,
        mounts: [fixture('library', 0), fixture('deratereference-seed', 1)],
        history: [
          { packageId: 'past', sourceId: 'approved-local', generatedAt, versions: ['2024', '2025'] }
        ],
        calls: [], pending: {}, nextToken: 0, malformedRemaining: 0
      })
      const issue = kind => {
        if (Object.keys(state.pending).length >= 4) throw { code: 'preview-unavailable' }
        const token = '00000000-0000-4000-8000-' + String(++state.nextToken).padStart(12, '0')
        state.pending[token] = kind
        state.lastPreviewToken = token
        return token
      }
      const take = (token, kind) => {
        const issued = state.pending[token]
        delete state.pending[token]
        if (issued !== kind) throw { code: 'preview-invalid' }
      }
      let listener = 0
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
      return {

        transformCallback: () => ++listener,
        unregisterCallback() {},
        async invoke(cmd, args) {
          if (cmd.startsWith('catalog_local_')) state.calls.push([cmd, args])
          const check = (expected) => {
            if (expected !== state.generation) throw { code: 'stale-generation' }
          }
          if (cmd === 'plugin:event|listen') return ++listener
          if (cmd === 'plugin:event|unlisten') return null
          if (cmd === 'plugin:app|version') return 'browser-ipc'
          if (cmd === 'plugin:window|is_maximized' || cmd === 'diagnostics_status') return false
          if (cmd.startsWith('catalog_') && !cmd.startsWith('catalog_local_')) {
            await window.__reportCatalogViolation('Retired Catalog IPC: ' + cmd)
            throw new Error('Retired Catalog IPC: ' + cmd)
          }
          const projectionBytes = (parts) => parts.reduce((sum, part) => sum + new TextEncoder().encode(JSON.stringify(part)).length, 0)
          const projectionPart = () => {
            const mount = state.mounts.find(item => item.packageId === 'library')
            if (!mount?.enabled) return null
            return {
                  partKey: 'samsung:Exact-01+T',
                  packageId: 'library',
                  version: mount.version,
                  archiveSha256: mount.archiveSha256,
                  usage: mount.usage,
                  origin: mount.origin,
                  record: {
                    mfr: 'samsung',
                    mpn: 'Exact-01+T',
                    schemaKey: 'mlcc',
                    status: 'tombstone'
                  }
                }
          }
          if (cmd === 'catalog_local_summary')
            return structuredClone({
              protocolVersion: 'derate.catalog/1.0',
              snapshotKey: 'browser-' + state.generation,
              generation: state.generation,
              mounts: state.mounts,
              history: state.history.map((item) => ({
                ...item,
                versions: item.versions.length,
                versionIds: item.versions
              })),
              projectionBytes: projectionPart() ? projectionBytes([projectionPart()]) : 0,
              counts: { draft: 0, verified: 0, tombstone: projectionPart() ? 1 : 0 }
            })
          if (cmd === 'catalog_local_preview') {
            check(args.expectedGeneration)
            const current = state.mounts.find(item => item.packageId === 'library')
            const point = { version: current.version, generatedAt: current.generatedAt, archiveSha256: current.archiveSha256 }
            const result = {
              current: point,
              highest: state.older ? { version: 'v3', generatedAt: highestAt, archiveSha256: 'c'.repeat(64) } : point,
              olderDirection: state.older ? 'backward' : null,
              token: issue(state.older ? 'older' : 'import'),
              expectedGeneration: state.generation,
              packageId: 'library',
              version: state.older ? 'v1' : 'v2',
              archiveSha256: state.older ? sha : upgradedSha,
              generatedAt: state.older ? generatedAt : upgradedAt,
              partCount: 3,
              sourceChanged: true,
              canReauthorizeSelection: !state.older && current.usage === 'selection' && current.enabled,
              impact: { added: 1, overridden: 1, shadowed: 1, draft: 1, tombstone: 1, retiredWinners: 0 }
            }
            if (state.malformedRemaining > 0) {
              const patch = [
                { canReauthorizeSelection: undefined },
                { impact: { ...result.impact, shadowed: -1 } },
                { generatedAt: '2025-02-30T08:00:00Z' },
                { olderDirection: 'forward' }
              ][4 - state.malformedRemaining--]
              return { ...result, ...patch }
            }
            return result
          }
          if (cmd === 'catalog_local_confirm') {
            take(args.token, state.older ? 'older' : 'import')
            if (state.older) {
              if (!args.replaceSource || !args.useOlderVersion)
                throw { code: 'catalog-version-rollback' }
              Object.assign(
                state.mounts.find((item) => item.packageId === 'library'),
                {
                  version: 'v1',
                  archiveSha256: sha,
                  generatedAt,
                  sourceId: 'external:archive:' + sha,
                  usage: 'reference'
                }
              )
              return ++state.generation
            }
            if (!args.replaceSource)
              throw { code: 'catalog-source-conflict' }
            Object.assign(state.mounts.find(item => item.packageId === 'library'), {
              version: 'v2',
              archiveSha256: upgradedSha,
              generatedAt: upgradedAt,
              sourceId: 'external:archive:' + upgradedSha,
              usage: 'reference'
            })
            return ++state.generation
          }
          if (cmd === 'catalog_local_discard') {
            delete state.pending[args.token]
            return null
          }
          if (cmd === 'catalog_local_hold') return 'browser-isolated-snapshot'
          if (cmd === 'catalog_local_release') return null
          if (cmd === 'catalog_local_change') {
            check(args.expectedGeneration)
            const { change } = args
            if (change.kind === 'reorder') {
              state.mounts = change.packageIds.map((id, priority) => ({
                ...state.mounts.find((item) => item.packageId === id),
                priority
              }))
            } else if (change.kind === 'usage' && change.packageId === 'library') {
              state.mounts.find((item) => item.packageId === 'library').usage = change.usage
            } else if (change.kind === 'enabled') {
              state.mounts.find((item) => item.packageId === change.packageId).enabled =
                change.enabled
            } else throw new Error('Invalid simulated local change')
            return ++state.generation
          }
          if (cmd === 'catalog_local_seed_restore') {
            check(args.expectedGeneration)
            state.mounts.find((item) => item.packageId === 'deratereference-seed').enabled = true
            return ++state.generation
          }
          if (cmd === 'catalog_local_lookup') {
            check(args.expectedGeneration)
            if (args.partKey !== 'samsung:Exact-01+T') return null
            const mount = state.mounts.find(item => item.packageId === 'library')
            return {
              partKey: args.partKey,
              packageId: mount.packageId,
              version: mount.version,
              archiveSha256: mount.archiveSha256,
              usage: mount.usage,
              origin: mount.origin,
              record: { mfr: 'samsung', mpn: 'Exact-01+T', schemaKey: 'mlcc', status: 'tombstone' }
            }
          }
          if (cmd === 'catalog_local_history_preview') {
            check(args.expectedGeneration)
            return {
              ...state.history.find((item) => item.packageId === args.packageId),
              token: issue('history'),
              expectedGeneration: state.generation
            }
          }
          if (cmd === 'catalog_local_history_confirm') {
            take(args.token, 'history')
            state.history = []
            return ++state.generation
          }
          // The only additional query permitted from background consumers is an isolated page.
          if (cmd === 'catalog_local_parts') {
            check(args.expectedGeneration)
            const part = projectionPart()
            const parts = part ? [part] : []
            return {
              generation: args.expectedGeneration,
              offset: args.offset,
              total: parts.length,
              parts,
              projectionBytes: projectionBytes(parts)
            }
          }
          throw new Error('Unimplemented browser IPC: ' + cmd)
        }
      }
    })

    const entry = new URL('/tools/part-number-routing/workbench.html', base)
    entry.searchParams.set('route', '/tools/settings?section=catalog-maintenance')
    const panel = page.getByTestId('catalog-local-maintenance')
    const library = panel.getByTestId('catalog-local-mount-library')
    // Cold Vite dependency discovery can trigger a prep reload. Stabilize before assertions.
    for (let i = 0; i < 3; i++) {
      await page.goto(entry.href, { waitUntil: 'domcontentloaded' })
      try {
        await page.waitForFunction(() => window.__wbReady === true, undefined, { timeout: 8_000 })
        await library.waitFor({ timeout: 8_000 })
        break
      } catch (error) {
        if (i === 2) {
          console.error(
            JSON.stringify(
              await page.evaluate(() => ({
                route: location.href,
                body: document.body.innerText.slice(0, 1700),
                lastCalls: window.__catalogMaintenanceBrowser?.calls.slice(-8)
              }))
            ),
            errors
          )
          throw error
        }
      }
    }
    const calls = () => page.evaluate(() => window.__catalogMaintenanceBrowser.calls)
    const checked = (entry) => receipt.cases.push({ entry, ok: true })
    const ready = async (locator, text) => {
      await locator.getByText(text, { exact: false }).first().waitFor()
    }

    await ready(panel, '屏蔽 1')
    await ready(panel.getByTestId('catalog-local-mount-deratereference-seed'), '虚拟参考，不可采购')
    assert.equal(await page.getByTestId('catalog-maintenance').count(), 0)
    checked('settings-route-and-embedded-reference')

    const preview = panel.getByTestId('catalog-local-preview')
    const lastToken = () => page.evaluate(() => window.__catalogMaintenanceBrowser.lastPreviewToken)
    await page.evaluate(() => { window.__catalogMaintenanceBrowser.malformedRemaining = 4 })
    for (let i = 0; i < 4; i++) {
      await panel.getByTestId('catalog-local-choose').click()
      await panel.locator('.cl-error').waitFor()
      const token = await lastToken()
      assert.equal(await preview.count(), 0)
      assert.equal(await page.evaluate(() => Object.keys(window.__catalogMaintenanceBrowser.pending).length), 0)
      assert.ok((await calls()).some(([c, a]) => c === 'catalog_local_discard' && a.token === token))
    }
    assert.ok(!(await calls()).some(([c]) => c === 'catalog_local_confirm'))
    checked('four-malformed-previews-release-real-tokens-before-fifth-legal-preview')

    await panel.getByTestId('catalog-local-choose').click()
    await ready(preview, '被遮蔽 1')
    const importToken = await lastToken()
    const confirm = preview.getByRole('button', { name: '确认导入', exact: true })
    assert.equal(await confirm.isDisabled(), true)
    await preview.getByRole('checkbox').check()
    await confirm.click()
    await ready(library, 'external:archive:' + 'b'.repeat(64))
    assert.ok(
      (await calls()).some(
        ([c, a]) =>
          c === 'catalog_local_confirm' && a.token === importToken && a.replaceSource === true
      )
    )
    checked('impacts-and-explicit-source-replacement')

    await library.getByRole('button', { name: '下移', exact: true }).click()
    const technical = panel.getByTestId('catalog-local-generation')
    assert.equal(await technical.evaluate(el => el.open), false)
    await technical.locator('summary').click()
    await ready(technical, '代数 9')
    assert.deepEqual(
      await panel.locator('ol li').evaluateAll((items) => items.map((el) => el.dataset.testid)),
      ['catalog-local-mount-deratereference-seed', 'catalog-local-mount-library']
    )
    await library.getByRole('button', { name: '授权选用', exact: true }).click()
    await panel.getByRole('button', { name: '确认授权', exact: true }).click()
    await ready(library, '允许选用')
    checked('generation-fenced-order-and-selection-control')

    await panel.getByLabel('厂家标识').fill('samsung')
    await panel.getByLabel('完整料号').fill(' Exact-01+T ')
    await panel.getByRole('button', { name: '查询', exact: true }).click()
    const lookup = panel.getByTestId('catalog-local-lookup')
    await ready(lookup, 'library / v2')
    await ready(lookup, '屏蔽，不可用于推荐')
    checked('exact-identity-and-tombstone-source')

    await panel.getByRole('button', { name: '查看清除历史影响', exact: true }).click()
    const recovery = panel.getByTestId('catalog-local-recovery')
    await ready(recovery, '回滚保护')
    const historyToken = await lastToken()
    const clear = recovery.getByRole('button', { name: '确认清除历史', exact: true })
    assert.equal(await clear.isDisabled(), true)
    await recovery.getByLabel('输入包 ID 确认').fill('past')
    await clear.click()
    await ready(panel, '包历史已清除')
    assert.ok(
      (await calls()).some(
        ([c, a]) => c === 'catalog_local_history_confirm' && a.token === historyToken
      )
    )
    checked('exact-id-history-recovery-confirmation')

    const seed = panel.getByTestId('catalog-local-mount-deratereference-seed')
    const restore = panel.getByRole('button', { name: '恢复内置 Seed', exact: true })
    assert.equal(await restore.isDisabled(), true)
    await seed.getByRole('button', { name: '停用', exact: true }).click()
    await ready(seed, '停用 · 仅供参考')
    await restore.click()
    await ready(seed, '启用 · 仅供参考')
    await ready(library, '允许选用')
    assert.ok(
      (await calls()).some(
        ([c, a]) => c === 'catalog_local_seed_restore' && a.expectedGeneration === 12
      )
    )
    checked('seed-restore-preserves-other-mounts')

    await page.evaluate(() => {
      window.__catalogMaintenanceBrowser.older = true
    })
    await panel.getByTestId('catalog-local-choose').click()
    const older = preview.getByTestId('catalog-local-older-version')
    await ready(older, '历史最高：v3')
    const cancelledOlderToken = await lastToken()
    const olderConfirm = preview.getByRole('button', { name: '确认切换至所选版本', exact: true })
    assert.equal(await olderConfirm.isDisabled(), true)
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '取消预览')
    await preview.getByRole('button', { name: '取消预览', exact: true }).click()
    await preview.waitFor({ state: 'detached' })
    assert.ok(
      (await calls()).some(([c, a]) => c === 'catalog_local_discard' && a.token === cancelledOlderToken)
    )
    await panel.getByTestId('catalog-local-choose').click()
    await older.getByRole('checkbox').check()
    const confirmedOlderToken = await lastToken()
    assert.notEqual(confirmedOlderToken, cancelledOlderToken)
    assert.equal(await olderConfirm.isDisabled(), true)
    await preview.getByRole('checkbox').nth(1).check()
    await olderConfirm.click()
    await ready(library, 'external:archive:' + 'a'.repeat(64))
    assert.ok(
      (await calls()).some(
        ([c, a]) =>
          c === 'catalog_local_confirm' &&
          a.token === confirmedOlderToken &&
          a.replaceSource === true &&
          a.useOlderVersion === true
      )
    )
    checked('older-file-default-cancel-and-independent-confirmations')
    const appCalls = (await calls()).length
    await page.goto(base + '/workbench-validation.html', { waitUntil: 'domcontentloaded' })
    const validation = page.getByRole('navigation', { name: '隔离验证工具' })
    await validation.getByRole('button', { name: '本地器件库', exact: true }).click()
    await panel.waitFor()
    assert.equal(await page.locator('.part-selection').count(), 1, 'live workbench was destroyed')
    assert.equal(await page.locator('.part-selection').isVisible(), false)
    await validation.getByRole('button', { name: '选型工作台', exact: true }).click()
    await panel.waitFor({ state: 'detached' })
    assert.equal(await page.locator('.part-selection').isVisible(), true)
    checked('validation-shell-keeps-workbench-mounted')

    receipt.ipcCalls = appCalls + (await calls()).length

    // Actual preference editor in a new document, with synthetic native Catalog
    // records for exactly the same manufacturers as the built-in rules.
    const prefEntry = new URL('/tools/part-number-routing/workbench.html', base)
    prefEntry.searchParams.set('route', '/tools/settings?section=manufacturer-preferences')
    await page.goto(prefEntry.href, { waitUntil: 'domcontentloaded' })
    const preferences = page.getByTestId('manufacturer-preferences')
    await preferences.waitFor()
    await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      const generation = 77
      const sha = 'b'.repeat(64)
      const mount = {
        packageId:'pref-fixture', version:'v1', sourceId:'pref-fixture', usage:'selection',
        enabled:true, priority:0, origin:'external', archiveSha256:sha,
        generatedAt:'2025-04-02T08:00:00Z', partCount:3
      }
      const record = (mfr, schemaKey, series, specs) => ({
        partKey:mfr + ':SYNTHETIC-PREFERENCE', packageId:mount.packageId, version:mount.version,
        archiveSha256:sha, usage:mount.usage, origin:mount.origin,
        record:{mfr, mpn:'SYNTHETIC-PREFERENCE', schemaKey, status:'verified',
          series, seriesName:series.toUpperCase(), packageCode:'0603', specs}
      })
      const parts = [
        record('cctc','mlcc','tcc',{capacitanceF:1e-7, dielectric:'X7R', ratedVoltageV:50, tolerancePercent:10}),
        record('giantohm','resistor','gr',{resistanceOhm:100, tolerancePercent:1, ratedPowerW:0.1}),
        record('scientic','inductor','skfb',{inductanceH:1e-6, dcrOhm:0.1})
      ]
      window.__TAURI_INTERNALS__.invoke = async (cmd,args) => {
        if (cmd === 'catalog_local_summary') return { protocolVersion:'derate.catalog/1.0',
          generation, snapshotKey:'pref-fixture', mounts:[mount], history:[], projectionBytes:parts.reduce((sum, part) => sum+new TextEncoder().encode(JSON.stringify(part)).length,0),
          counts:{verified:3,draft:0,tombstone:0} }
        if (cmd === 'catalog_local_parts') return {generation, offset:args.offset, total:parts.length,
          parts:parts.slice(args.offset,args.offset + args.limit), projectionBytes:parts.slice(args.offset,args.offset + args.limit).reduce((sum, part) => sum+new TextEncoder().encode(JSON.stringify(part)).length,0)}
        if (cmd === 'catalog_local_hold') return 'pref-fixture-hold'
        if (cmd === 'catalog_local_release') return null
        return invoke(cmd,args)
      }
      await (await import('/src/features/catalog/index.ts')).getCatalogApplication().loadFacts(true)
    })
    const rule = preferences.getByTestId('manufacturer-preference-mlcc-rules-cctc')
    const catalog = preferences.getByTestId('manufacturer-preference-mlcc-catalog-cctc')
    const resistor = preferences.getByTestId('manufacturer-preference-resistor-catalog-giantohm')
    const inductor = preferences.getByTestId('manufacturer-preference-inductor-catalog-scientic')
    for (const option of [rule,catalog,resistor,inductor]) await option.waitFor()
    const config = () => page.evaluate(async () => {
      const store = (await import('/src/features/settings/desktopSettings.ts')).useDesktopSettingsStoreWithOut()
      return { revision:store.recommendationRevision, config:JSON.parse(JSON.stringify(store.recommendationConfig)),
        raw:localStorage.getItem('tool-auto-recommendation-preferences:v3') }
    })
    const original = await config()
    const chooseMode = (option, selected) => option.locator('.el-radio').filter({hasText:selected?'自定义系列':'使用默认：全部纳入'}).click()
    const save = preferences.getByRole('button',{name:'保存并应用',exact:true})
    const dirty = preferences.getByTestId('recommendation-dirty')
    await chooseMode(rule,true)
    await rule.locator('.el-checkbox').filter({hasText:'TCC'}).first().click()
    await rule.locator('.el-checkbox').filter({hasText:'X7R'}).click()
    await save.click()
    await dirty.waitFor({state:'hidden'})
    const rulesSaved = await config()
    assert.equal(rulesSaved.revision,original.revision + 1)
    const ruleKey = '["mlcc","rules","cctc"]'
    const catalogKey = '["mlcc","catalog","cctc"]'
    assert.equal(rulesSaved.config.mlcc[ruleKey].mode,'selected')
    assert.equal(rulesSaved.config.mlcc[ruleKey].seriesKeys.length,1)
    assert.deepEqual(Object.values(rulesSaved.config.mlcc[ruleKey].seriesDielectricKeys),[['X7R']])
    assert.equal(rulesSaved.config.mlcc[catalogKey],undefined)
    assert.equal(await catalog.locator('input[value="all"]').isChecked(),true)
    assert.equal(await resistor.locator('input[value="all"]').isChecked(),true)

    await chooseMode(catalog,true)
    await catalog.locator('.el-checkbox').filter({hasText:'TCC'}).first().click()
    await catalog.locator('.el-checkbox').filter({hasText:'X7R'}).click()
    await save.click()
    await dirty.waitFor({state:'hidden'})
    const both = await config()
    assert.equal(both.revision,rulesSaved.revision + 1)
    assert.deepEqual(both.config.mlcc[ruleKey],rulesSaved.config.mlcc[ruleKey])
    assert.equal(both.config.mlcc[catalogKey].mode,'selected')
    assert.notDeepEqual(both.config.mlcc[catalogKey].seriesKeys,both.config.mlcc[ruleKey].seriesKeys)

    // Another manufacturer: reversible empty edit is not a dirty draft. Saving
    // a real empty restriction and resetting to default deletes that key.
    await chooseMode(resistor,true)
    await dirty.waitFor()
    await chooseMode(resistor,false)
    await dirty.waitFor({state:'hidden'})
    assert.equal(await save.isDisabled(),true)
    assert.equal((await config()).revision,both.revision)
    await chooseMode(resistor,true)
    await save.click()
    await dirty.waitFor({state:'hidden'})
    const resistorKey = '["resistor","catalog","giantohm"]'
    const restricted = await config()
    assert.equal(restricted.config.resistor[resistorKey].mode,'selected')
    assert.equal(restricted.revision,both.revision + 1)
    await chooseMode(resistor,false)
    await save.click()
    await dirty.waitFor({state:'hidden'})
    const cleared = await config()
    assert.equal(cleared.config.resistor[resistorKey],undefined)
    assert.equal(cleared.revision,restricted.revision + 1)
    assert.deepEqual(cleared.config.mlcc,both.config.mlcc)

    // Equivalent external storage ordering plus a default residue cannot cause
    // a false conflict/revision or an implicit write.
    await page.evaluate(({config}) => {
      const mlcc = Object.fromEntries(Object.entries(config.mlcc).reverse())
      mlcc['["mlcc","bundled","cctc"]'] = {mode:'all',seriesKeys:[],seriesDielectricKeys:{unused:[]}}
      const key = 'tool-auto-recommendation-preferences:v3'
      window.dispatchEvent(new StorageEvent('storage',{key,newValue:JSON.stringify({
        schemaVersion:3,config:{resistor:config.resistor,mlcc,inductor:config.inductor}
      })}))
    },cleared)
    const equivalent = await config()
    assert.deepEqual(equivalent,cleared)
    assert.equal(await preferences.getByTestId('recommendation-conflict').count(),0)
    assert.equal(await dirty.count(),0)
    assert.equal(await save.isDisabled(),true)
    await page.getByRole('button',{name:'物料选型',exact:true}).click()
    await page.waitForFunction(() => location.pathname === '/tools/part-number/selector')
    assert.equal(await page.getByRole('dialog',{name:'离开全局设置？',exact:true}).count(),0)
    receipt.preference = { revisionDelta:cleared.revision-original.revision, ruleKey, catalogKey,
      deletedKey:resistorKey, equivalentRevision:equivalent.revision }
    checked('preference-source-isolation-equivalent-draft-and-default-deletion')
    assert.deepEqual(egress, [])
    assert.deepEqual(errors, [])
    assert.equal(receipt.cases.length, 10)
    receipt.verdict = 'PASS'
    receipt.externalRequests = egress
    receipt.pageErrors = errors
    fs.mkdirSync(RUN_DIR, { recursive: true })
    fs.writeFileSync(RECEIPT_PATH, JSON.stringify(receipt, null, 2))
    console.log(JSON.stringify(receipt, null, 2))
})
