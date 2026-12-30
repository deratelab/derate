export const LOCAL_CATALOG_PROTOCOL = 'derate.catalog/1.0' as const
export const STATUS = ['verified', 'draft', 'tombstone'] as const
export type LocalCatalogStatus = (typeof STATUS)[number]
export type LocalCatalogUsage = 'reference' | 'selection'
export type LocalCatalogOrigin = 'external' | 'embedded'
export type LocalCatalogCounts = Readonly<Record<LocalCatalogStatus, number>>
export interface LocalCatalogMount {
  readonly packageId: string
  readonly version: string
  readonly archiveSha256: string
  readonly sourceId: string
  readonly usage: LocalCatalogUsage
  readonly enabled: boolean
  readonly priority: number
  readonly generatedAt: string
  readonly partCount: number
  readonly origin: LocalCatalogOrigin
  readonly counts?: LocalCatalogCounts
  readonly shadowedCount?: number
}
export interface LocalCatalogHistory {
  readonly packageId: string
  readonly sourceId: string
  readonly generatedAt: string
  readonly versions: number
  readonly versionIds?: readonly string[]
}
export interface LocalCatalogSummary {
  readonly protocolVersion: typeof LOCAL_CATALOG_PROTOCOL
  readonly generation: number
  readonly mounts: readonly LocalCatalogMount[]
  readonly history: readonly LocalCatalogHistory[]
  readonly counts: LocalCatalogCounts
  readonly projectionBytes: number
  readonly snapshotKey: string
  readonly legacyDetected?: boolean
}
