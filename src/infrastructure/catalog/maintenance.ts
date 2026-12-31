import { invoke } from '@tauri-apps/api/core'

import type { LocalCatalogMount as Mount } from '@/shared/catalog'
export type { Mount }

export type Change =
  | { kind: 'usage'; packageId: string; usage: Mount['usage'] }
  | { kind: 'enabled'; packageId: string; enabled: boolean }
  | { kind: 'unmount'; packageId: string }
  | { kind: 'reorder'; packageIds: string[] }
  | { kind: 'disableBatch'; packageIds: string[] }

/** DTO and command mapping only; confirmation and revision fences remain with the feature. */
export const catalogMaintenanceIpc = {
  discard: (input: { token: string }) => invoke<void>('catalog_local_discard', input),
  preview: (input: { expectedGeneration: number }) =>
    invoke<unknown>('catalog_local_preview', input),
  confirm: (input: {
    token: string
    replaceSource: boolean
    useOlderVersion?: boolean
    reauthorizeSelection?: boolean
  }) => invoke<number>('catalog_local_confirm', input),
  change: (input: { expectedGeneration: number; change: Change }) =>
    invoke<number>('catalog_local_change', input),
  restoreSeed: (input: { expectedGeneration: number }) =>
    invoke<number>('catalog_local_seed_restore', input),
  previewHistory: (input: { expectedGeneration: number; packageId: string }) =>
    invoke<unknown>('catalog_local_history_preview', input),
  confirmHistory: (input: { token: string }) =>
    invoke<number>('catalog_local_history_confirm', input),
  lookup: (input: { expectedGeneration: number; partKey: string }) =>
    invoke<unknown>('catalog_local_lookup', input)
}
