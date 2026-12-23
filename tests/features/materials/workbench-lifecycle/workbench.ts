import { vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import ElementPlus from 'element-plus'
import { webcrypto, randomUUID } from 'node:crypto'
import { disposeMaterialService } from '@/features/materials/application-service'
import { disposeCatalogApplication } from '@/features/catalog'
import { localSummaryFixture } from '../../catalog/record-fixture'
import PartSelectionTool from '@/views/tools/part-number/PartSelectionTool.vue'
import { type BusinessRun, type BusinessRunView } from '@/features/materials/engine'
import { type BusinessComputationPort } from '@/features/materials/worker-client'
import { buildCandidateDisplayIndex, readCandidateDisplayPage } from '@/features/materials/candidate-display'

Object.defineProperty(globalThis, 'crypto', {
  value: {
    subtle: webcrypto.subtle,
    randomUUID,
    getRandomValues: (array: ArrayBufferView): ArrayBufferView =>
      webcrypto.getRandomValues(array as Uint8Array)
  } as unknown as Crypto,
  configurable: true,
  writable: true
})

const mocks = vi.hoisted(() => {
  let releaseRun: ((view: Record<string, unknown>) => void) | null = null
  let gate: Promise<Record<string, unknown>>
  const disposeSpy = vi.fn()
  const computation = {
    catalogDetails: vi.fn(),
    verifyTarget: vi.fn(async () => {
      throw new Error('unused-target-operation')
    }),
    run: vi.fn(async (run: BusinessRun) => ({ ...(await gate), id: run.id })),
    page: vi.fn<Parameters<BusinessComputationPort['page']>, ReturnType<BusinessComputationPort['page']>>(async () => []),
    opaquePage: vi.fn<Parameters<BusinessComputationPort['opaquePage']>, ReturnType<BusinessComputationPort['opaquePage']>>(async () => []),
    displayPage: vi.fn<
      Parameters<BusinessComputationPort['displayPage']>,
      ReturnType<BusinessComputationPort['displayPage']>
    >(),
    cancel: vi.fn(),
    release: vi.fn(async () => {}),
    dispose: disposeSpy
  }
  return {
    invoke: vi.fn(),
    save: vi.fn<[string, Uint8Array], Promise<boolean>>(async () => true),
    clipboard: vi.fn<[string], Promise<{ ok: true } | { ok: false; reason: string }>>(async () => ({ ok: true })),
    listen: vi.fn<unknown[], Promise<() => void>>(async () => () => {}),
    computation,
    disposeSpy,
    newGate(): void {
      gate = new Promise<Record<string, unknown>>((resolve) => {
        releaseRun = resolve
      })
    },
    resetComputation(): void {
      computation.run.mockImplementation(async (run: { id: string }) => ({
        ...(await gate),
        id: run.id
      }))
    },
    resolveGate(view: Record<string, unknown>): void {
      releaseRun?.(view)
      releaseRun = null
    }
  }
})

vi.mock('@/infrastructure/material-files/native', () => ({
  businessImportPort: {
    choose: async () => null,
    consume: async () => {
      throw new Error('unused')
    }
  },
  saveBusinessExport: (name: string, bytes: Uint8Array) => mocks.save(name, bytes)
}))
vi.mock('@/infrastructure/desktop/clipboard', () => ({ writeTextToClipboard: (text: string) => mocks.clipboard(text) }))
vi.mock('@/features/materials/worker-client', () => ({
  createBusinessWorkerClient: () => mocks.computation
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => mocks.invoke(...args) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: (...args: unknown[]) => mocks.listen(...args) }))

export const completedView = (): BusinessRunView => ({
  id: 'ignored',
  request: { category: 'resistor', textTokens: [], capability: {} } as BusinessRunView['request'],
  blocked: false,
  complete: true,
  totalCount: 0,
  availableCount: 0,
  opaqueCount: 0,
  evaluatedCount: 0,
  diagnostics: [],
  ruleEvidence: [],
  inputEvidence: {}
})

const mounted: VueWrapper[] = []
export async function mountPage(initialPath = '/'): Promise<VueWrapper> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: PartSelectionTool }]
  })
  await router.push(initialPath)
  await router.isReady()
  const wrapper = mount(PartSelectionTool, {
    attachTo: document.body,
    global: { plugins: [ElementPlus, router] }
  })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  localStorage.removeItem('derate-recent-inputs:v1')
  disposeMaterialService()
  disposeCatalogApplication()
  mocks.newGate()
  vi.clearAllMocks()
  mocks.computation.run.mockReset()
  mocks.resetComputation()
  mocks.computation.page.mockReset().mockResolvedValue([])
  mocks.computation.opaquePage.mockReset().mockResolvedValue([])
  mocks.save.mockReset().mockResolvedValue(true)
  mocks.clipboard.mockReset().mockResolvedValue({ ok: true })
  mocks.computation.catalogDetails.mockReset()
  mocks.listen.mockReset().mockImplementation(async () => () => {})
  mocks.computation.displayPage.mockReset().mockImplementation(
    async (id, captured, category, offsets, size) => {
      const decisions = await mocks.computation.page(id, 0, 999)
      const pool = {
        availableCount: decisions.length,
        page: (offset: number, limit: number) => decisions.slice(offset, offset + limit)
      }
      return readCandidateDisplayPage(
        pool,
        buildCandidateDisplayIndex(pool, captured, category),
        offsets,
        size
      )
    }
  )
  mocks.invoke.mockReset().mockImplementation(async (command: string) =>
    command === 'catalog_local_summary'
      ? localSummaryFixture([], 0)
      : null
  )
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  disposeMaterialService()
  disposeCatalogApplication()
})

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

export { mocks }
