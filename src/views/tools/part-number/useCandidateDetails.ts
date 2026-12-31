import { computed, nextTick, ref, shallowRef, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { t } from '@/composables/useLocale'
import type { CatalogApplicationState } from '@/features/catalog'
import { formatCatalogUserError } from '@/features/catalog-records/read'
import {
  localCatalogIdentity,
  sameLocalCatalogProjection,
  type LocalCatalogItem
} from '@/features/catalog-records/local-catalog'
import { readRetainedLocalCatalogDetail } from '@/features/catalog/read'
import type { BusinessFact } from '@/features/materials/part-number/candidate-evaluation'
import type {
  CatalogApplicationDetails,
  MaterialApplication
} from '@/features/materials/material-application'
import type { BusinessCandidateRow } from './panels/businessCandidateDisplay'

interface CandidateDetailPort {
  application: Pick<MaterialApplication, 'catalogDetails'>
  currentRowId: Readonly<Ref<string>>
  catalogState: Readonly<Ref<CatalogApplicationState>>
}

/** Detail and viewport are page-local; the Catalog application still owns facts and generation. */
export function useCandidateDetails({
  application,
  currentRowId,
  catalogState
}: CandidateDetailPort) {
  const detailRow = shallowRef<BusinessCandidateRow | null>(null)
  const detailOpaque = shallowRef<BusinessFact | null>(null)
  const detailPower = shallowRef<LocalCatalogItem | null>(null)
  const detailOpen = computed(
    () => detailRow.value !== null || detailOpaque.value !== null || detailPower.value !== null
  )
  const detailKey = computed(() => {
    if (detailRow.value) return `row:${detailSourceRowId}:${detailRow.value.decision.fact.identity}`
    if (detailOpaque.value) return `opaque:${detailSourceRowId}:${detailOpaque.value.identity}`
    if (detailPower.value)
      return `power:${detailPower.value.partKey}:${detailPower.value.version}:${detailPower.value.archiveSha256}`
    return ''
  })
  const detailWide = ref(false)
  const detailDrawerOpen = ref(false)
  let detailMediaQuery: MediaQueryList | null = null
  let detailMediaHandler: ((event: MediaQueryListEvent) => void) | null = null
  let detailUserClosing = false
  let detailTrigger: HTMLElement | null = null
  let detailScrollSnapshots: { target: Element; top: number; left: number }[] = []
  let detailWindowScroll: { x: number; y: number } | null = null
  function captureScrollPositions(anchor: HTMLElement | null): void {
    detailScrollSnapshots = []
    if (typeof window !== 'undefined') {
      detailWindowScroll = { x: window.scrollX, y: window.scrollY }
    } else {
      detailWindowScroll = null
    }
    if (typeof document === 'undefined') return
    const seen = new Set<Element>()
    const record = (el: Element | null) => {
      if (!el || seen.has(el)) return
      if (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth) {
        seen.add(el)
        detailScrollSnapshots.push({ target: el, top: el.scrollTop, left: el.scrollLeft })
      }
    }
    for (let cur: Element | null = anchor; cur; cur = cur.parentElement) record(cur)
    document.querySelectorAll('.ps-main, .el-scrollbar__wrap').forEach((el) => record(el))
  }
  function restoreScrollPositions(
    snapshots: readonly { target: Element; top: number; left: number }[],
    win: { x: number; y: number } | null
  ): void {
    const apply = () => {
      for (const item of snapshots) {
        if (item.target.isConnected) {
          item.target.scrollTop = item.top
          item.target.scrollLeft = item.left
        }
      }
      if (win && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo(win.x, win.y)
      }
    }
    apply()
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!detailOpen.value) apply()
      })
    }
  }
  function rememberDetailTrigger(): void {
    if (typeof document === 'undefined') return
    const active = document.activeElement
    const trigger = active instanceof HTMLElement && active !== document.body ? active : null
    if (!detailOpen.value) {
      detailTrigger = trigger
      captureScrollPositions(trigger)
    } else if (trigger) {
      detailTrigger = trigger
    }
  }

  const detailCatalog = shallowRef<CatalogApplicationDetails | null>(null)
  const detailCatalogLoading = ref(false)
  const detailErrorCode = shallowRef<unknown>('')
  const detailCatalogError = computed(() => formatCatalogUserError(detailErrorCode.value))
  let detailCatalogRevision = 0
  let detailSourceRowId = ''
  async function loadDetailCatalog(offset = 0): Promise<void> {
    const candidate = detailRow.value?.decision.fact ?? detailOpaque.value
    if (!candidate || !detailSourceRowId) return
    const revision = ++detailCatalogRevision
    const rowId = detailSourceRowId
    const identity = candidate.identity
    detailCatalogLoading.value = true
    detailErrorCode.value = ''
    try {
      const page = await application.catalogDetails(rowId, identity, offset)
      if (
        revision !== detailCatalogRevision ||
        (detailRow.value?.decision.fact ?? detailOpaque.value) !== candidate ||
        detailSourceRowId !== rowId
      )
        return
      detailCatalog.value = page
      const source = catalogState.value.summary?.state
      if (
        offset === 0 &&
        !page.catalogIdentityCount &&
        (source === 'no-active' || source === 'no-verified')
      ) {
        ElMessage.info(t('materials.no-verified-records-rules-still-viewable'))
      }
    } catch (reason) {
      if (revision === detailCatalogRevision) {
        detailCatalog.value = null
        detailErrorCode.value = reason
      }
    } finally {
      if (revision === detailCatalogRevision) detailCatalogLoading.value = false
    }
  }
  function openDetail(row: BusinessCandidateRow): void {
    rememberDetailTrigger()
    detailCatalogRevision++
    detailCatalog.value = null
    detailCatalogLoading.value = false
    detailErrorCode.value = ''
    detailOpaque.value = null
    detailPower.value = null
    detailSourceRowId = currentRowId.value
    detailRow.value = row
    void loadDetailCatalog()
    detailDrawerOpen.value = !detailWide.value
  }
  function openOpaqueDetail(fact: BusinessFact): void {
    resetDetail(false)
    rememberDetailTrigger()
    detailSourceRowId = currentRowId.value
    detailOpaque.value = fact
    detailDrawerOpen.value = !detailWide.value
    void loadDetailCatalog()
  }
  function openPowerDetail(item: LocalCatalogItem, generation: number): void {
    resetDetail(false)
    rememberDetailTrigger()
    detailPower.value = item
    detailDrawerOpen.value = !detailWide.value
    const revision = ++detailCatalogRevision
    detailCatalogLoading.value = true
    detailErrorCode.value = ''
    void readRetainedLocalCatalogDetail({
      generation,
      partKey: item.partKey,
      packageId: item.packageId,
      version: item.version,
      archiveSha256: item.archiveSha256
    })
      .then((detail) => {
        if (revision !== detailCatalogRevision || detailPower.value !== item) return
        if (!sameLocalCatalogProjection(item, detail))
          throw new Error('catalog-local-projection-invalid')
        const identity = localCatalogIdentity(item, generation)
        detailCatalog.value = {
          runId: 'power-filter',
          candidateIdentity: identity,
          totalCount: 1,
          offset: 0,
          catalogIdentityCount: 1,
          recommendations: [null],
          items: [
            {
              runId: 'power-filter',
              candidateIdentity: identity,
              catalogIdentity: identity,
              state: 'opaque',
              localCatalogItem: item,
              detail,
              rule: null,
              fields: [],
              decision: null
            }
          ]
        }
      })
      .catch((reason) => {
        if (revision === detailCatalogRevision && detailPower.value === item) {
          detailCatalog.value = null
          detailErrorCode.value = reason
        }
      })
      .finally(() => {
        if (revision === detailCatalogRevision) detailCatalogLoading.value = false
      })
  }
  function closeDetail(): void {
    resetDetail(true)
  }
  function resetDetail(restoreFocus: boolean): void {
    const trigger = detailTrigger
    const snapshots = detailScrollSnapshots
    const winScroll = detailWindowScroll
    detailTrigger = null
    detailScrollSnapshots = []
    detailWindowScroll = null
    detailCatalogRevision++
    detailSourceRowId = ''
    detailCatalog.value = null
    detailCatalogLoading.value = false
    detailErrorCode.value = ''
    detailRow.value = null
    detailOpaque.value = null
    detailPower.value = null
    detailDrawerOpen.value = false
    if (restoreFocus)
      void nextTick(() => {
        if (detailOpen.value) return
        if (trigger?.isConnected) trigger.focus({ preventScroll: true })
        restoreScrollPositions(snapshots, winScroll)
      })
  }
  function syncDetailWide(wide: boolean): void {
    detailWide.value = wide
    detailDrawerOpen.value = detailOpen.value && !wide
  }
  function onDetailDrawerBeforeClose(done: () => void): void {
    detailUserClosing = true
    done()
  }
  function onDetailDrawerChange(open: boolean): void {
    if (open) {
      detailUserClosing = false
      return
    }
    if (detailUserClosing) {
      detailUserClosing = false
      closeDetail()
    }
  }

  function bindDetailViewport(): void {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      detailMediaQuery = window.matchMedia('(min-width: 1281px)')
      detailMediaHandler = (event) => syncDetailWide(event.matches)
      syncDetailWide(detailMediaQuery.matches)
      detailMediaQuery.addEventListener?.('change', detailMediaHandler)
    } else {
      syncDetailWide(true)
    }
  }

  function unbindDetailViewport(): void {
    if (detailMediaQuery && detailMediaHandler)
      detailMediaQuery.removeEventListener?.('change', detailMediaHandler)
    detailMediaQuery = null
    detailMediaHandler = null
  }

  return {
    detailRow,
    detailOpaque,
    detailOpen,
    detailKey,
    detailWide,
    detailDrawerOpen,
    detailCatalog,
    detailCatalogLoading,
    detailCatalogError,
    loadDetailCatalog,
    openDetail,
    openOpaqueDetail,
    openPowerDetail,
    closeDetail,
    onDetailDrawerBeforeClose,
    onDetailDrawerChange,
    bindDetailViewport,
    unbindDetailViewport
  }
}
