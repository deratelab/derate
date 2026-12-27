import { invoke } from '@tauri-apps/api/core'

export interface Mount {
  packageId: string
  version: string
  archiveSha256: string
  sourceId: string
  usage: 'reference' | 'selection'
  enabled: boolean
  priority: number
  generatedAt: string
  partCount: number
  origin: 'external' | 'embedded'
  shadowedCount: number
}

interface History {
  packageId: string
  sourceId: string
  generatedAt: string
  versions: number
  versionIds: string[]
}

export interface Summary {
  protocolVersion: 'derate.catalog/1.0'
  generation: number
  mounts: Mount[]
  history: History[]
  counts: Record<'draft' | 'verified' | 'tombstone', number>
  snapshotKey: string
  legacyDetected?: boolean
}

interface VersionPoint {
  version: string
  generatedAt: string
  archiveSha256: string
}

export interface ImportPreview {
  token: string
  expectedGeneration: number
  packageId: string
  version: string
  archiveSha256: string
  generatedAt: string
  partCount: number
  sourceChanged: boolean
  canReauthorizeSelection: boolean
  current?: VersionPoint | null
  highest?: VersionPoint | null
  olderDirection?: 'backward' | 'forward' | 'same-time' | 'unmounted' | null
  impact: Record<'added' | 'overridden' | 'shadowed' | 'draft' | 'tombstone', number> & {
    retiredWinners?: number
  }
}

export interface RecoveryPreview extends Omit<History, 'versions' | 'versionIds'> {
  versions: string[]
  token: string
  expectedGeneration: number
}

export interface Lookup {
  partKey: string
  packageId: string
  version: string
  record: {
    status: 'draft' | 'verified' | 'tombstone'
    series?: string | null
    seriesName?: string | null
  }
}

export type Change =
  | { kind: 'usage'; packageId: string; usage: Mount['usage'] }
  | { kind: 'enabled'; packageId: string; enabled: boolean }
  | { kind: 'unmount'; packageId: string }
  | { kind: 'reorder'; packageIds: string[] }

/** DTO and command mapping only; confirmation and revision fences remain with the feature. */
export const catalogMaintenanceIpc = {
  summary: () => invoke<Summary>('catalog_local_summary'),
  discard: (input: { token: string }) => invoke<void>('catalog_local_discard', input),
  preview: (input: { expectedGeneration: number }) =>
    invoke<ImportPreview | null>('catalog_local_preview', input),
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
    invoke<RecoveryPreview>('catalog_local_history_preview', input),
  confirmHistory: (input: { token: string }) =>
    invoke<number>('catalog_local_history_confirm', input),
  lookup: (input: { expectedGeneration: number; partKey: string }) =>
    invoke<Lookup | null>('catalog_local_lookup', input)
}
