import { scienticAllSeriesSourceAdapter } from './adapters/scientic-all-series-source'

export type SourceBatchStatus = 'PARTIAL' | 'BLOCKED'

export interface SourceBatchOutput {
  contract: unknown
  corpus: unknown
  report: unknown
  status: SourceBatchStatus
  fingerprint: string
  summary: Record<string, number>
}

export interface SourceBatchAdapter {
  profileId: string
  prepare(frontendRoot: string): SourceBatchOutput
}

const SOURCE_BATCH_ADAPTERS: readonly SourceBatchAdapter[] = [scienticAllSeriesSourceAdapter]

export function sourceBatchAdapterByProfile(profileId: string): SourceBatchAdapter | undefined {
  return SOURCE_BATCH_ADAPTERS.find((adapter) => adapter.profileId === profileId)
}
