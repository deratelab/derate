import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const requireCjs = createRequire(import.meta.url)
const { browserTarget } = requireCjs('../../tools/developer-cli/lib/browser.cjs') as {
  browserTarget: (
    env: NodeJS.ProcessEnv,
    chromium: { executablePath: () => string }
  ) => { options: unknown; available: boolean; missing: string }
}

describe('portable Playwright browser target', () => {
  it('chooses the Playwright revision and preserves an explicit custom binary override', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'derate-browser-target-'))
    try {
      const executable = path.join(root, 'browser binary')
      writeFileSync(executable, '')
      const chromium = { executablePath: () => executable }

      expect(browserTarget({}, chromium)).toMatchObject({
        available: true,
        options: { headless: true, channel: 'chromium' }
      })

      expect(browserTarget({ TAURI_VERIFY_EDGE_EXECUTABLE: executable }, chromium)).toMatchObject({
        available: true,
        options: { headless: true, executablePath: executable }
      })
      expect(existsSync(executable)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports install guidance and never falls back silently on an invalid override', () => {
    const chromium = { executablePath: () => path.join(tmpdir(), 'missing-derate-browser') }
    expect(browserTarget({}, chromium)).toMatchObject({
      available: false,
      missing: expect.stringContaining('pnpm exec playwright install chromium')
    })

    expect(browserTarget({ TAURI_VERIFY_EDGE_EXECUTABLE: './relative' }, chromium)).toMatchObject({
      available: false,
      missing: expect.stringContaining('existing absolute executable')
    })
  })
})
