import { afterEach, expect, it, vi } from 'vitest'
import { openAdminWindow } from '@/composables/useAdminWindow'

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
afterEach(() => { vi.unstubAllEnvs() })

it('does not invoke the native admin command without a valid private endpoint', async () => {
  vi.stubEnv('VITE_REMOTE_ADMIN_URL', '')
  await openAdminWindow()
  vi.stubEnv('VITE_REMOTE_ADMIN_URL', 'http://admin.example.test')
  await openAdminWindow()
  expect(invoke).not.toHaveBeenCalled()
})

it('invokes native admin with no caller-supplied URL', async () => {
  vi.stubEnv('VITE_REMOTE_ADMIN_URL', 'https://admin.example.test')
  await openAdminWindow()
  expect(invoke.mock.calls).toEqual([['open_remote_admin']])
})
