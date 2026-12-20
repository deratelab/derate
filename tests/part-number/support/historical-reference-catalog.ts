import { readEvidenceFile, resolveEvidencePath } from '../../../tools/part-number-series-import/evidence-paths'
import type { PartDatabaseEntry } from '@/domain/part-number/types'

const historicalCatalog = 'tests/fixtures/part-number/reference-catalog/part-database.json'

export const partDatabase = JSON.parse(readEvidenceFile(historicalCatalog).toString('utf8')) as PartDatabaseEntry[]

export function historicalCatalogPath(): string {
  return resolveEvidencePath(historicalCatalog)
}
