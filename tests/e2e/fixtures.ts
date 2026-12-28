import { test as base, type Browser, type TestInfo } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

/** Only the absent Tauri boundary is synthetic; app and Workers run normally. */
interface NativeBridge {
  invoke: (command: string, args?: unknown) => Promise<unknown>
  transformCallback?: (...args: unknown[]) => number
  unregisterCallback?: (...args: unknown[]) => void
}
type MockInstaller = <Payload = undefined>(
  initialize: (payload: Payload) => NativeBridge,
  payload?: Payload
) => Promise<void>

export const test = base.extend<{ tauriMock: MockInstaller; networkFence: void }>({
  networkFence: [async ({ context, baseURL }, use) => {
    if (!baseURL) throw Error('Missing E2E baseURL')
    const origin = new URL(baseURL).origin
    const egress: string[] = []
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin) {
        egress.push(url.href)
        await route.abort()
      } else {
        await route.continue()
      }
    })
    await context.routeWebSocket('**/*', socket => {
      const url = new URL(socket.url())
      if (url.host !== new URL(origin).host) {
        egress.push(url.href)
        void socket.close()
      } else {
        socket.connectToServer()
      }
    })
    await use()
    if (egress.length) throw Error('Unexpected external requests: ' + egress.join(', '))
  }, { auto: true }],
  tauriMock: async ({ page }, use) => {
    await use(async (initialize, payload) => {
      // As with addInitScript(function, arg), the initializer must be self-contained.
      // Apply the standard single-main-window metadata before the app starts.
      await page.addInitScript({ content:
        '(() => { const mock = (' + initialize.toString() + ')(' + (JSON.stringify(payload) ?? 'undefined') + ');' +
        'if (!mock || typeof mock.invoke !== "function") throw Error("Missing synthetic native bridge");' +
        'window.__TAURI_INTERNALS__ = {metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},' +
        'transformCallback:()=>1,unregisterCallback:()=>{},...mock}; })();' })
    })
  }
})

export function receiptDirectory(info: TestInfo): string {
  const dir = path.resolve(process.env.TAURI_VERIFY_RUN_DIR || info.outputDir)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function browserIdentity(browser: Browser) {
  return {
    browser: browser.version(),
    executor: process.env.TAURI_VERIFY_EDGE_EXECUTABLE ? 'custom Chromium executable' : 'Playwright Chromium'
  }
}
