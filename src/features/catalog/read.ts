import { equal } from '@/shared/immutable'
import { invoke } from '@tauri-apps/api/core'
import {
  sameLocalCatalogProjection,
  beginLocalCatalogSnapshot,
  decodeLocalCatalogDetail,
  localCatalogSummary,
  type LocalCatalogDetail,
  type LocalCatalogIdentity,
  type LocalCatalogItem,
  type LocalCatalogSnapshot,
  type LocalCatalogSummary
} from '@/features/catalog-records/local-catalog'
import {
  hasVerifiedLocalCatalogFact,
  mayAuthorizeLocalCatalog,
  projectLocalCatalog,
  type LocalCatalogRules
} from '@/features/catalog-records/local-catalog-projection'
import type { BusinessFact } from '@/domain/part-number'

/** The only read/lease mapping for generation-fenced Catalog snapshots. */
export async function readLocalCatalogSummary(
  call: typeof invoke = invoke
): Promise<LocalCatalogSummary> {
  return localCatalogSummary(await call<unknown>('catalog_local_summary'))
}

export async function readLocalCatalogSnapshot(
  call: typeof invoke = invoke,
  summary?: LocalCatalogSummary
): Promise<LocalCatalogSnapshot> {
  const decoder = beginLocalCatalogSnapshot(summary ?? (await readLocalCatalogSummary(call)))
  while (decoder.nextOffset < decoder.total) {
    decoder.append(
      await call<unknown>('catalog_local_parts', {
        expectedGeneration: decoder.generation,
        offset: decoder.nextOffset,
        limit: decoder.pageSize
      })
    )
  }
  decoder.assertCounts()
  return decoder.finish(await call<unknown>('catalog_local_summary'))
}

export async function readLocalCatalogDetail(
  identity: LocalCatalogIdentity,
  call: typeof invoke = invoke,
  snapshotToken?: string
): Promise<LocalCatalogDetail> {
  const { generation, ...key } = identity
  const raw = await call<unknown>('catalog_local_part', {
    expectedGeneration: generation,
    ...key,
    ...(snapshotToken ? { snapshotToken } : {})
  })
  return decodeLocalCatalogDetail(raw, key)
}

/** Resolve the exact live projection, never a retained explanatory lease. */
export async function hydrateCurrentCatalogFact(
  candidate: BusinessFact,
  facts: readonly BusinessFact[],
  purpose: 'selection' | 'linkage'
): Promise<BusinessFact> {
  const current = facts.find((fact) => fact.identity === candidate.identity)
  if (!current || !equal(current, candidate))
    throw new Error(
      purpose === 'selection'
        ? 'catalog-local-projection-invalid'
        : 'catalog-local-refresh-required'
    )
  return hydrateLocalCatalogFact(current, invoke, purpose)
}
export async function hydrateLocalCatalogFact(
  fact: BusinessFact,
  call: typeof invoke = invoke,
  purpose: 'selection' | 'linkage' = 'selection'
): Promise<BusinessFact> {
  if (fact.source !== 'catalog-local') return fact
  if (purpose === 'selection' && !mayAuthorizeLocalCatalog(fact))
    throw new Error('catalog-local-authorization-invalid')
  const item = fact.evidence.localCatalogItem as LocalCatalogItem
  const { partKey, packageId, version, archiveSha256 } = item
  const catalogDetail = await readLocalCatalogDetail(
    {
      partKey,
      packageId,
      version,
      archiveSha256,
      generation: fact.evidence.generation as number
    },
    call
  )
  const hydrated = { ...fact, evidence: { ...fact.evidence, catalogDetail } }
  if (purpose === 'linkage') {
    if (!sameLocalCatalogProjection(item, catalogDetail))
      throw new Error('catalog-local-refresh-required')
  } else if (!hasVerifiedLocalCatalogFact(hydrated))
    throw new Error('catalog-local-evidence-invalid')
  return hydrated
}

interface LocalCatalogLease {
  readonly scope: string
  readonly token: Promise<string>
  count: number
}
const detailLeases = new Map<number, LocalCatalogLease>()

/** One native lease per retained generation, shared by all current Workbench pools. */
export async function holdLocalCatalogDetails(
  scope: LocalCatalogRules,
  call: typeof invoke = invoke
): Promise<() => Promise<void>> {
  const generation = scope.generation
  const current = detailLeases.get(generation)
  if (current && current.scope !== scope.key) throw new Error('catalog-local-refresh-required')
  const lease = current ?? {
    scope: scope.key,
    token: call<string>('catalog_local_hold', { expectedGeneration: generation }).then((token) => {
      if (typeof token !== 'string' || !token) throw new Error('catalog-local-lease-invalid')
      return token
    }),
    count: 0
  }
  if (!current) detailLeases.set(generation, lease)
  lease.count++
  try {
    await lease.token
  } catch (error) {
    lease.count--
    if (!lease.count && detailLeases.get(generation) === lease) detailLeases.delete(generation)
    throw error
  }
  let released = false
  return async () => {
    if (released) return
    released = true
    if (--lease.count === 0 && detailLeases.get(generation) === lease) {
      detailLeases.delete(generation)
      await call('catalog_local_release', { token: await lease.token })
    }
  }
}

/** Only explanation uses retained authority; selection always hydrates without a lease. */
export async function readRetainedLocalCatalogDetail(
  identity: LocalCatalogIdentity,
  call: typeof invoke = invoke
): Promise<LocalCatalogDetail> {
  const lease = detailLeases.get(identity.generation)
  return readLocalCatalogDetail(identity, call, lease ? await lease.token : undefined)
}

export async function loadLocalCatalogProjection(
  call: typeof invoke = invoke,
  summary?: LocalCatalogSummary
) {
  return projectLocalCatalog(await readLocalCatalogSnapshot(call, summary))
}
