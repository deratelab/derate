import { invoke } from '@tauri-apps/api/core'
import { releaseConfig } from '@/infrastructure/desktop/releaseConfig'

/** The native command independently enforces the configured endpoint and caller window. */
export async function openAdminWindow(): Promise<void> {
  if (!releaseConfig.remoteAdminUrl) return
  try {
    await invoke('open_remote_admin')
  } catch {
    console.warn('[useAdminWindow] 无法打开管理后台')
  }
}
