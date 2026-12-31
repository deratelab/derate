'use strict'

const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { launchBrowser } = require('../developer-cli/lib/browser.cjs')
const { classifyCapacity } = require('./workbench-capacity-outcomes.cjs')

const samples = [
  '电阻 1kΩ 0603 ±1% 0.1W',
  '电阻 10kΩ 0603 ±1% 0.1W',
  '电容 100nF 0603 X7R 50V',
  '电感 10µH 0805 ±20%',
  'GR0603F10KT5G00',
  '低噪声电源用',
  '电阻 0Ω 0603',
  '100nF 0603'
]
const makeBom = (size, unique, highRepeat) =>
  Array.from({ length: size }, (_, i) => {
    if (highRepeat) return samples[0]
    if (unique) return '电阻 ' + (1200 + i) + 'Ω 0603 ±1% 0.1W'
    const variant = 1200 + (i % 1000)
    return i % 4 === 0 ? '电阻 ' + variant + 'Ω 0603 ±1% 0.1W' : samples[i % samples.length]
  }).join('\n')
const sumFields = ['completed', 'partial', 'blocked', 'failed', 'cancelled', 'unprocessed']
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const repo = path.resolve(__dirname, '../..')
const port = Number(process.env.DERATE_CAPACITY_PORT || 52337)
const base = 'http://127.0.0.1:' + port
const output = process.env.DERATE_CAPACITY_RECEIPT
const budget = 25_000
const profile = process.env.DERATE_CAPACITY_PROFILE === '1'
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim()
assert.ok(Number.isInteger(port) && port > 1024 && port < 65536)
assert.ok(output, 'DERATE_CAPACITY_RECEIPT must name a local report file')

// Capture only the synthetic cold batch. Replay its requests after clearing the
// application so inspecting engine accounting never changes the timed Worker run.
function captureBatch() {
  const batch = { runs: [], views: new Map(), replyBytes: 0, replies: 0 }
  window.__capacityBatch = batch
  const send = Worker.prototype.postMessage
  const observed = new WeakSet()
  Worker.prototype.postMessage = function (message, ...args) {
    if (window.__capacityWorker.sample && message.protocol === 1) {
      if (!observed.has(this)) {
        observed.add(this)
        this.addEventListener('message', ({ data }) => {
          if (!window.__capacityWorker.sample || data.protocol !== 1) return
          batch.replies++
          batch.replyBytes += new TextEncoder().encode(JSON.stringify(data)).length
          const view = data.result
          if (view?.availableCount !== undefined)
            batch.views.set(view.id, [view.availableCount, view.complete, view.blocked])
        })
      }
      if (message.operation === 'facts') batch.facts = message.facts
      if (message.operation === 'context') batch.context = message
      if (message.operation === 'run') batch.runs.push(message.run)
    }
    return send.call(this, message, ...args)
  }
}

async function replayBatch(size) {
  const { BusinessEngine } = await import('/src/features/materials/engine.ts')
  const { materialRules } = await import('/src/domain/part-number/rule-core/defaults.ts')
  const { facts, context, runs, views, replyBytes, replies } = window.__capacityBatch
  if (facts?.length !== 0 || !context || runs.length !== size || views.size !== size)
    throw new Error('Expected one complete rules-only Worker batch')
  const { policy, preferredManufacturers, catalogRules } = context
  const engine = new BusinessEngine(materialRules)
  const blocked = []
  let candidates = 0
  let empty = 0
  const started = performance.now()
  for (const run of runs) {
    const view = await engine.run(
      { ...run, facts, policy, preferredManufacturers, catalogRules },
      { aborted: false }
    )
    const [count, complete, rejected] = views.get(run.id)
    if (count !== view.availableCount || complete !== view.complete || rejected !== view.blocked)
      throw new Error('Worker and pool replay disagree for ' + run.input.input.text)
    if (rejected) {
      blocked.push({
        text: run.input.input.text,
        reasons: view.diagnostics.map(({ kind, field }) => ({ kind, field }))
      })
    } else if (!complete || view.totalCount !== count) {
      throw new Error('Incomplete candidate enumeration')
    } else if (!count) empty++
    candidates += count
  }
  const replayMs = performance.now() - started
  const retained = engine.poolUsage
  for (const run of runs.slice(0, -1)) engine.release(run.id)
  const lastHandle = engine.poolUsage
  engine.release(runs.at(-1).id)
  return {
    replies, replyBytes, replayMs, candidates, empty, blocked, retained, lastHandle,
    released: engine.poolUsage
  }
}

async function main() {
  // Refuse to reuse any existing server on the measurement port.
  await fetch(base, { signal: AbortSignal.timeout(400) }).then(
    () => {
      throw new Error('capacity port is occupied')
    },
    () => {}
  )
  const vite = spawn(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      '--mode',
      'tools',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--strictPort'
    ],
    { cwd: repo, stdio: 'inherit', windowsHide: true }
  )
  let browser
  try {
    let served = false
    for (let attempt = 0; attempt < 120 && vite.exitCode === null; attempt++) {
      served = await fetch(base, { signal: AbortSignal.timeout(500) }).then(
        (r) => r.ok,
        () => false
      )
      if (served) break
      await sleep(250)
    }
    assert.ok(served, 'isolated capacity server did not start')
    const launcher = await launchBrowser()
    browser = launcher.browser
    const result = {
      baseline: {
        head: git('rev-parse', 'HEAD'),
        tree: git('rev-parse', 'HEAD^{tree}'),
        dirtyPaths: git('status', '--porcelain').split('\n').filter(Boolean),
        harnessSha256: createHash('sha256').update(fs.readFileSync(__filename)).digest('hex')
      },
      host: {
        os: os.platform(),
        release: os.release(),
        arch: os.arch(),
        cpu: os.cpus()[0]?.model,
        logicalCores: os.availableParallelism(),
        ram: os.totalmem(),
        node: process.version,
        browser: await browser.version(),
        browserTarget: launcher.executor
      },
      harnessDeadlineMs: budget,
      samples: [],
      split: {
        component: 'actual Vue BOM view',
        service: 'real MaterialApplication and module Worker without BOM table',
        workerBytes: profile
          ? 'UTF-8 JSON estimate of Worker requests and replies through batch completion, excluding clear'
          : 'JSON encoding of Worker requests only, not native IPC; sampled separately',
        memory: 'main-renderer JS heap sampled; not whole-process or Worker RSS'
      }
    }
    const persist = () => fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n')
    persist()
    const browserCase = async ({
      size,
      layer,
      warm = false,
      sampleTraffic = false,
      manualCancel = false,
      mixed = false,
      unique = false,
      highRepeat = false,
      inspectPagination = false,
      expected = 'complete',
      repeat = 1
    }) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      const text = makeBom(size, unique, highRepeat)
      const fingerprint = createHash('sha256').update(text).digest('hex')
      try {
        if (profile) await page.addInitScript(captureBatch)
        await page.addInitScript(() => {
          window.__capacityWorker = { count: 0, jsonBytes: 0, sample: false }
          const send = Worker.prototype.postMessage
          Worker.prototype.postMessage = function (message, ...args) {
            window.__capacityWorker.count++
            if (window.__capacityWorker.sample)
              window.__capacityWorker.jsonBytes += new TextEncoder().encode(
                JSON.stringify(message)
              ).length
            return send.call(this, message, ...args)
          }
        })
        await page.goto(base + '/tools/part-number-routing/workbench.html', {
          waitUntil: 'domcontentloaded',
          timeout: 45_000
        })
        await page.waitForFunction(() => window.__wbReady === true, undefined, { timeout: 45_000 })
        await page.evaluate(async () => {
          const { getMaterialService } = await import(
            '/src/features/materials/application-service.ts'
          )
          window.__capacityService = getMaterialService()
          const { application, workspace } = window.__capacityService
          window.__capacityBegin = ({ budget, sampleTraffic, manualCancel }) => {
            const measurement = {
              start: performance.now(),
              first: null,
              maxFrameGap: 0,
              maxTask: 0,
              maxHeapBytes: performance.memory?.usedJSHeapSize ?? null,
              cancelledAt: null
            }
            // Replacing pasted rows can retire the warm-up job in the same update.
            const jobsBefore = new Set(workspace.current.jobs.map((job) => job.id))
            let active = true
            let lastFrame = measurement.start
            const watchFrame = (now) => {
              if (!active) return
              measurement.maxFrameGap = Math.max(measurement.maxFrameGap, now - lastFrame)
              lastFrame = now
              requestAnimationFrame(watchFrame)
            }
            requestAnimationFrame(watchFrame)
            const long = new PerformanceObserver((entries) => {
              for (const event of entries.getEntries())
                measurement.maxTask = Math.max(measurement.maxTask, event.duration)
            })
            long.observe({ type: 'longtask' })
            const mem = setInterval(() => {
              if (measurement.maxHeapBytes !== null)
                measurement.maxHeapBytes = Math.max(
                  measurement.maxHeapBytes,
                  performance.memory.usedJSHeapSize
                )
            }, 100)
            const until = setTimeout(
              () => {
                measurement.cancelledAt = performance.now() - measurement.start
                application.cancelAll()
              },
              manualCancel ? 70 : budget
            )
            const unsubscribe = workspace.subscribe(() => {
              const jobs = workspace.current.jobs
              const job = jobs.find((item) => !jobsBefore.has(item.id))
              if (measurement.first === null && Number(job?.summary.processed) > 0)
                measurement.first = performance.now() - measurement.start
            })
            window.__capacityWorker.count = 0
            window.__capacityWorker.jsonBytes = 0
            window.__capacityWorker.sample = sampleTraffic
            window.__capacityEnd = () => {
              window.__capacityWorker.sample = false
              active = false
              unsubscribe()
              clearInterval(mem)
              clearTimeout(until)
              for (const event of long.takeRecords())
                measurement.maxTask = Math.max(measurement.maxTask, event.duration)
              long.disconnect()
              const totalMs = performance.now() - measurement.start
              return {
                firstMs: measurement.first,
                totalMs,
                maxFrameGapMs: measurement.maxFrameGap,
                maxLongTaskMs: measurement.maxTask,
                maxMainHeapBytes: measurement.maxHeapBytes,
                cancelRequestedAtMs: measurement.cancelledAt,
                cancelLatencyMs:
                  measurement.cancelledAt === null ? null : totalMs - measurement.cancelledAt,
                workerMessages: window.__capacityWorker.count,
                workerRequestJsonBytes: sampleTraffic ? window.__capacityWorker.jsonBytes : null
              }
            }
          }
        })
        if (layer === 'component') {
          await page.getByTestId('material-tab-bom').click()
          await page
            .getByTestId('material-view-bom')
            .getByRole('textbox', { name: 'BOM 文本输入' })
            .fill(text)
        }
        const stats = await page.evaluate(
          async ({ layer, size, text, budget, warm, sampleTraffic, manualCancel, mixed, inspectPagination }) => {
            const { application, workspace } = window.__capacityService
            if (warm) await application.runBomBatch('电阻 560Ω 0603 ±1% 0.1W', null, [])
            let submitted = text
            let imported = []
            let importMs = null
            let inputFileBytes = null
            let inputFileSha256 = null
            if (mixed) {
              const importStarted = performance.now()
              const { FileService } = await import('/src/features/materials/files/client.ts')
              const portion = Math.floor(size / 2)
              submitted = text
                .split('\n')
                .slice(0, size - portion)
                .join('\n')
              const csv =
                '物料描述,阻值,封装,精度\n' +
                Array.from(
                  { length: portion },
                  (_, i) => '合成电阻,' + (1200 + i) + 'Ω,0603,±1%'
                ).join('\n')
              const bytes = new TextEncoder().encode(csv)
              const sha = Array.from(
                new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
                (ch) => ch.toString(16).padStart(2, '0')
              ).join('')
              // Use the actual file Worker; the grant port supplies controlled synthetic bytes.
              const fileService = new FileService({
                choose: async () => 'synthetic-capacity-fixture',
                consume: async () => ({ name: 'synthetic-capacity.csv', sha256: sha, format: 'csv', bytes })
              })
              const parsed = await fileService.choose()
              if (!parsed) throw new Error('fixture file grant unexpectedly cancelled')
              inputFileBytes = bytes.length
              inputFileSha256 = sha
              imported = await application.importSheet(
                { id: sha, ...parsed.artifact, evidence: {} }, parsed.sheet, 'resistor'
              )
              importMs = performance.now() - importStarted
            }
            const jobsBefore = new Set(workspace.current.jobs.map((job) => job.id))
            window.__capacityBegin({ budget, sampleTraffic, manualCancel })
            let result
            let error
            try {
              if (layer === 'service') {
                const value = await application.runBomBatch(submitted, null, imported)
                result = value.summary
                error = value.failure ? String(value.failure.cause) : null
              } else {
                const editor = document.querySelector(
                  '[data-testid="material-view-bom"] textarea[aria-label="BOM 文本输入"]'
                )
                if (!editor) throw new Error('BOM input unavailable')
                const ended = new Promise((resolve, reject) => {
                  let timer
                  const stop = workspace.subscribe(() => {
                    const jobs = workspace.current.jobs
                    const last = jobs.find((job) => !jobsBefore.has(job.id))
                    if (!last || last.state === 'running') return
                    clearTimeout(timer)
                    stop()
                    resolve(last.summary)
                  })
                  timer = setTimeout(() => {
                    stop()
                    reject(new Error('BOM component did not reach a terminal state'))
                  }, budget + 6000)
                })
                editor.dispatchEvent(
                  new KeyboardEvent('keydown', {
                    key: 'Enter',
                    bubbles: true,
                    cancelable: true,
                    ctrlKey: true
                  })
                )
                result = await ended
                error = result.error ?? null
              }
            } catch (cause) {
              error = String(cause)
            }
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
            const timing = window.__capacityEnd()
            // Keep batch timing comparable. The UI publishes drafts after the job ends.
            let publishedDrafts = null
            const batchEnd = performance.now()
            if (layer === 'component' && !error) {
              const panel = document.querySelector('[data-testid="material-view-bom"]')
              for (;;) {
                const failure = panel.querySelector('.bom-error')
                if (failure) throw new Error(failure.textContent)
                const count = panel.querySelector('.bom-notice')?.textContent.match(/自动填入草稿 (\d+) 行/)
                if (count) {
                  publishedDrafts = Number(count[1])
                  break
                }
                if (performance.now() - batchEnd > budget)
                  throw new Error('BOM draft publication timed out')
                await new Promise((resolve) => requestAnimationFrame(resolve))
              }
            }
            const active = workspace.current
            const newest = active.jobs.find((job) => !jobsBefore.has(job.id))
            const rowSet = new Set(newest?.rowIds ?? [])
            const rows = active.rows.filter((row) => rowSet.has(row.id))
            const summary = result ?? newest?.summary ?? null
            const outcome =
              summary &&
              Object.fromEntries(
                [
                  'total',
                  'completed',
                  'partial',
                  'blocked',
                  'failed',
                  'cancelled',
                  'unprocessed',
                  'complete'
                ].map((k) => [k, summary[k]])
              )
            const measurements = {
              ...timing,
              error: error ?? null,
              summary: outcome,
              requestedRows: size,
              importMs,
              inputFileBytes,
              inputFileSha256,
              importedRows: imported.length,
              jobState: newest?.state ?? null,
              actualRows: rows.length,
              distinctPhysicalRows: new Set(
                rows.map((row) => row.entry + ':' + row.source.rowNumber)
              ).size,
              trustedWrites: rows.filter((row) => row.selection?.trust === 'catalog-verified').length,
              publicationMs: layer === 'component' ? performance.now() - batchEnd : null,
              publishedDrafts,
              invalidWrites: rows.filter((row) => row.selection && (
                row.lastRun?.state !== 'completed' || row.selection.manual !== false ||
                row.selection.recommended !== false
              )).length,
              recommendedWrites: rows.filter((row) => row.selection?.recommended === true).length,
              nonDraftWrites: rows.filter((row) => row.selection && row.selection.trust !== 'unverified').length,
              selections: rows.filter((row) => row.selection).length
            }
            if (manualCancel) {
              const retry = await application.runBomBatch('电阻 560Ω 0603 ±1% 0.1W', null, [])
              measurements.recoveryRows = retry.summary.total
              if (retry.failure || retry.summary.completed !== 1)
                throw new Error('small retry after cancellation did not complete')
            }
            if (inspectPagination) {
              const view = document.querySelector('[data-testid="material-view-bom"]')
              const checkboxes = () => [...view.querySelectorAll('.el-table__body input[type="checkbox"]')]
              const waitFor = async (condition) => {
                const end = performance.now() + 10_000
                while (!condition() && performance.now() < end)
                  await new Promise((resolve) => setTimeout(resolve, 20))
                if (!condition()) throw new Error('BOM pagination did not settle')
              }
              const nextPage = view.querySelector('.el-pagination .btn-next')
              const previousPage = view.querySelector('.el-pagination .btn-prev')
              if (!nextPage || !previousPage) throw new Error('BOM pagination unavailable')
              await waitFor(() => checkboxes().length === 50 && !checkboxes()[0].disabled)
              checkboxes()[0].click()
              nextPage.click()
              await waitFor(() => checkboxes().length === 50 && !checkboxes()[0].checked)
              nextPage.click()
              await waitFor(() => checkboxes().length === 1 && !checkboxes()[0].disabled)
              checkboxes()[0].click()
              previousPage.click()
              await waitFor(() => checkboxes().length === 50 && !checkboxes()[0].checked)
              previousPage.click()
              await waitFor(() => checkboxes().length === 50 && checkboxes()[0].checked)
              const { materialSessionView } = await import('/src/views/tools/part-number/sessionView.ts')
              const selected = materialSessionView(workspace).bomDraft.selected
              if (selected.join(',') !== [rows[0].id, rows[100].id].join(','))
                throw new Error('BOM cross-page selection changed physical row identity')
              measurements.pagination = { pageSizes: [50, 50, 1], retainedSelectedRows: selected.length }
              const beforeGroup = workspace.current.rows.map(row => [row.id, row.selection?.fact.identity ?? null])
              const related = view.querySelector('input[value="related"]')?.closest('label')
              const physical = view.querySelector('input[value="rows"]')?.closest('label')
              if (!related || !physical) throw new Error('BOM group review control unavailable')
              const groupStart = performance.now()
              related.click()
              await waitFor(() => view.querySelector('.bom-review-groups button'))
              const groups = [...view.querySelectorAll('.bom-review-groups > .el-button')]
              groups[0].click()
              await waitFor(() => view.querySelector('.bom-group-toolbar'))
              const groupVisibleRows = checkboxes().length
              const groupMs = performance.now() - groupStart
              physical.click()
              await waitFor(() => checkboxes().length === 50 && checkboxes()[0].checked)
              if (JSON.stringify(workspace.current.rows.map(row => [row.id, row.selection?.fact.identity ?? null])) !== JSON.stringify(beforeGroup))
                throw new Error('read-only group projection changed source/selection identity')
              if (materialSessionView(workspace).bomDraft.selected.join(',') !== selected.join(','))
                throw new Error('group projection changed checked identity')
              measurements.groupReview = { visibleGroups: groups.length, visibleRows: groupVisibleRows, groupMs, sourceRows: beforeGroup.length, retainedSelectedRows: selected.length }
              const searchInput = view.querySelector('[data-testid="bom-search"]')
              if (searchInput) {
                const filterStart = performance.now()
                searchInput.value = '10k'
                searchInput.dispatchEvent(new Event('input', { bubbles: true }))
                await waitFor(() => view.querySelector('[data-testid="bom-page-range"]'))
                const filteredRange = view.querySelector('[data-testid="bom-page-range"]')?.textContent ?? ''
                searchInput.value = ''
                searchInput.dispatchEvent(new Event('input', { bubbles: true }))
                await waitFor(() => checkboxes().length === 50)
                measurements.filtering = { filterMs: performance.now() - filterStart, filteredRange }
              }
              const { businessSelectionOutput } = await import('/src/features/materials/selection-output.ts')
              const initialExportMatrix = businessSelectionOutput(workspace.current)
              if (initialExportMatrix.rows.length !== 0)
                throw new Error('inline automatic BOM drafts should not enter selection export before adoption: ' + initialExportMatrix.rows.length)
              const draftedIds = workspace.current.rows.filter((row) => row.selection).map((row) => row.id)
              await application.adoptBomDrafts(draftedIds)
              const exportMatrix = businessSelectionOutput(workspace.current)
              if (exportMatrix.rows.length !== draftedIds.length)
                throw new Error('full-set export row count mismatch: ' + exportMatrix.rows.length + ' vs ' + draftedIds.length)
              measurements.exportCheck = { initialExportedRows: initialExportMatrix.rows.length, exportedRows: exportMatrix.rows.length, expectedRows: draftedIds.length }
            }
            await application.clear()
            return {
              ...measurements,
              afterClear: {
                rows: workspace.current.rows.length,
                jobs: workspace.current.jobs.length,
                cancelOwners: workspace.cancellations.size
              }
            }
          },
          { layer, size, text, budget, warm, sampleTraffic, manualCancel, mixed, inspectPagination }
        )
        assert.deepEqual(stats.afterClear, { rows: 0, jobs: 0, cancelOwners: 0 })
        if (layer === 'service') assert.equal(stats.selections, 0)
        else {
          assert.ok(stats.selections > 0)
          assert.equal(stats.selections, stats.publishedDrafts)
        }
        assert.equal(stats.invalidWrites, 0)
        assert.equal(stats.trustedWrites, 0)
        assert.equal(stats.recommendedWrites, 0)
        assert.equal(stats.nonDraftWrites, 0)
        if (stats.summary) {
          assert.equal(stats.actualRows, size)
          assert.equal(stats.distinctPhysicalRows, size)
          assert.equal(
            sumFields.reduce((n, k) => n + stats.summary[k], 0),
            size
          )
        } else {
          assert.ok(
            stats.error &&
              stats.actualRows === 0 &&
              (stats.error.includes('batch-identities-invalid') ||
                stats.error.includes('session-limit')),
            'missing outcome and no explicit admission failure: ' + JSON.stringify(stats)
          )
        }
        if (profile) {
          const pool = await page.evaluate(replayBatch, size)
          assert.equal(pool.replies, stats.workerMessages)
          assert.ok(pool.replyBytes > 0 && stats.workerRequestJsonBytes > 0)
          assert.equal(pool.blocked.length, stats.summary.blocked)
          assert.ok(pool.candidates > 0 && pool.retained.bytes > 0)
          assert.equal(pool.empty, 0)
          assert.ok(pool.lastHandle.bytes > 0)
          if (highRepeat) {
            assert.equal(pool.blocked.length, 0)
            assert.equal(pool.retained.candidates, pool.lastHandle.candidates)
            assert.equal(pool.candidates, size * pool.lastHandle.candidates)
          }
          assert.deepEqual(pool.released, { bytes: 0, candidates: 0 })
          stats.pool = pool
        }
        assert.deepEqual(errors, [])
        if (mixed) assert.equal(stats.importedRows, Math.floor(size / 2))
        const { observed, meetsExpectation } = classifyCapacity(stats, expected)
        result.samples.push({
          size,
          layer,
          warm,
          sampleTraffic,
          manualCancel,
          mixed,
          unique,
          highRepeat,
          expected,
          observed,
          meetsExpectation,
          repeat,
          fingerprint,
          inputBytes: Buffer.byteLength(text),
          ...stats
        })
        persist()
        console.log(
          JSON.stringify({
            size,
            layer,
            warm,
            unique,
          highRepeat,
            expected,
            observed,
            meetsExpectation,
            error: stats.error,
            totalMs: stats.totalMs,
            state: stats.jobState,
            summary: stats.summary
          })
        )
      } finally {
        await context.close()
      }
    }

    // First warm Vite dependency optimization only; exclude setup time from measurements.
    const primer = await browser.newPage()
    await primer.goto(base + '/tools/part-number-routing/workbench.html')
    await primer.waitForFunction(() => window.__wbReady === true)
    // Warm the module transform in a separate context, never the measured engine.
    if (profile) {
      await primer.evaluate(async () => {
        const { getMaterialService } = await import('/src/features/materials/application-service.ts')
        const { application } = getMaterialService()
        const run = await application.runBomBatch('电阻 560Ω 0603 ±1% 0.1W', null, [])
        if (run.summary.completed !== 1) throw new Error('Worker warmup failed')
        await application.clear()
      })
    }
    await primer.close()
    if (profile) {
      const options = { layer: 'service', sampleTraffic: true }
      await browserCase({ ...options, size: 1, highRepeat: true })
      for (const size of [1000, 5000]) {
        await browserCase({ ...options, size, highRepeat: true })
        await browserCase({ ...options, size, unique: true })
      }
    } else if (process.env.DERATE_CAPACITY_EXTENDED === '1') {
      for (const size of [1000, 5000]) {
        await browserCase({ size, layer: 'service', highRepeat: true })
        await browserCase({ size, layer: 'service', unique: true })
        await browserCase({ size, layer: 'service' })
      }
      await browserCase({ size: 101, layer: 'component', inspectPagination: true })
      await browserCase({ size: 500, layer: 'component', warm: true })
      await browserCase({ size: 1000, layer: 'service', warm: true, manualCancel: true, expected: 'cancelled' })
      await browserCase({ size: 20001, layer: 'service', expected: 'rejected' })
    } else {
      await browserCase({ size: 100, layer: 'service' })
      await browserCase({ size: 100, layer: 'service', warm: true, sampleTraffic: true })
      await browserCase({ size: 100, layer: 'component' })
      await browserCase({ size: 100, layer: 'service', mixed: true })
      for (const size of [500, 1000, 5000, 10000, 20000, 20001])
        await browserCase({ size, layer: 'service', expected: size > 20000 ? 'rejected' : 'complete' })
      await browserCase({ size: 500, layer: 'component', warm: true })
      await browserCase({ size: 1000, layer: 'service', warm: true, manualCancel: true, expected: 'cancelled' })
      await browserCase({ size: 1000, layer: 'service', unique: true })
      await browserCase({ size: 5000, layer: 'service', unique: true })
      for (const repeat of [2, 3]) {
        await browserCase({ size: 100, layer: 'service', warm: true, sampleTraffic: true, repeat })
        await browserCase({ size: 1000, layer: 'service', repeat })
      }
    }
    result.verdict = {
      collected: result.samples.length,
      met: result.samples.filter(item => item.meetsExpectation).length,
      unmet: result.samples.filter(item => !item.meetsExpectation).length,
      nativeIpcMeasurement: 'not-collected: browser uses a synthetic FileService grant port'
    }
    persist()
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (vite.exitCode === null) {
      const stopped = new Promise((resolve) => vite.once('exit', resolve))
      vite.kill()
      await Promise.race([sleep(3000), stopped])
    }
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
